require('dotenv').config();
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

// Import services
const db = require('./db');
const onlineUserManager = require('./OnlineUserManager');
const userAuthService = require('./UserAuthService');
const seatManager = require('./SeatManager');
const gameStateManager = require('./GameStateManager');
const adminService = require('./AdminService');
const gameSettings = require('./GameSettings');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// API Routes
app.post('/api/register', async (req, res) => {
    try {
        const { username, password } = req.body;
        const user = await userAuthService.register(username, password);
        res.json({ success: true, user });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

app.post('/api/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const user = await userAuthService.login(username, password);
        res.json({ success: true, user });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// WebSocket handling
wss.on('connection', (socket, req) => {
    // Generate a unique socket ID
    socket.id = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    const ip = req.socket.remoteAddress;

    socket.on('message', async (message) => {
        try {
            const data = JSON.parse(message);
            await handleWebSocketMessage(socket, data, ip);
        } catch (error) {
            console.error('Error handling WebSocket message:', error);
            socket.send(JSON.stringify({ event: 'error', message: 'Invalid message format' }));
        }
    });

    socket.on('close', async () => {
        // Find user by socket ID
        const userEntries = Array.from(onlineUserManager.onlineUsers.entries());
        const userEntry = userEntries.find(([_, value]) => value.socket === socket);
        
        if (userEntry) {
            const userId = userEntry[0];
            const username = userEntry[1].userInfo.username;
            console.log(`User ${username} (${userId}) disconnected (socket close)`);
            
            await onlineUserManager.userDisconnected(userId);
            await seatManager.leaveSeat(userId).catch(() => {});
            
            // Broadcast seat update to all users
            const seats = await seatManager.loadSeats();
            onlineUserManager.broadcast('table_seat_update', { seats });
            
            // Update all users (not just admins)
            const onlineUsers = onlineUserManager.getOnlineUsers();
            console.log(`Broadcasting online_users_update to all users. Online count: ${onlineUsers.length}`);
            onlineUserManager.broadcast('online_users_update', { onlineUsers });
        }
    });
});

// Clean up offline users from seats
async function cleanUpOfflineUsers() {
    try {
        // Get all occupied seats
        const seats = await seatManager.loadSeats();
        const occupiedSeats = seats.filter(seat => seat.user_id !== null);
        
        if (occupiedSeats.length === 0) {
            return; // No seats to clean up
        }
        
        // Get all online users
        const onlineUsers = onlineUserManager.getOnlineUsers();
        const onlineUserIds = new Set(onlineUsers.map(user => user.id));
        
        // Check each occupied seat
        for (const seat of occupiedSeats) {
            if (!onlineUserIds.has(seat.user_id)) {
                // User is offline but still in seat, remove them
                await seatManager.leaveSeat(seat.user_id).catch(() => {});
                console.log(`Cleaned up offline user ${seat.user_id} from seat ${seat.seat_number}`);
            }
        }
        
        // Check if game state needs to be updated
        const updatedSeats = await seatManager.loadSeats();
        const remainingOccupiedSeats = updatedSeats.filter(seat => seat.user_id !== null);
        
        // Broadcast updated seat data to all clients
        onlineUserManager.broadcast('table_seat_update', { seats: updatedSeats });
        
        // Update game state if needed - only end game if not enough players
        if (remainingOccupiedSeats.length < 2 && gameStateManager.gamePhase !== 'waiting') {
            // Not enough players to continue, end current game
            await gameStateManager.endGame().catch(() => {});
        }
        // Removed auto-start logic - game should only start when players are ready
        
    } catch (error) {
        console.error('Error cleaning up offline users:', error);
    }
}

// Handle WebSocket messages
async function handleWebSocketMessage(socket, message, ip) {
    const { event, data } = message;
    
    switch (event) {
        case 'register': {
            try {
                const user = await userAuthService.register(data.username, data.password);
                socket.send(JSON.stringify({ event: 'register_success', user }));
            } catch (error) {
                socket.send(JSON.stringify({ event: 'register_failure', message: error.message }));
            }
            break;
        }

        case 'login': {
            try {
                const onlineUsers = await onlineUserManager.userConnected(socket, data.user, ip);
                
                // Clean up offline users from seats
                await cleanUpOfflineUsers();
                
                socket.send(JSON.stringify({ event: 'login_success', user: data.user }));
                
                // Send initial data
                const seats = await seatManager.loadSeats();
                socket.send(JSON.stringify({ event: 'table_seat_update', seats }));
                socket.send(JSON.stringify({ event: 'game_state_update', gameState: gameStateManager.getGameState() }));
                
                // Update all users
                onlineUserManager.broadcast('online_users_update', { onlineUsers });
            } catch (error) {
                socket.send(JSON.stringify({ event: 'login_failure', message: error.message }));
            }
            break;
        }

        case 'logout': {
            // 先广播给其他用户，再断开连接
            await onlineUserManager.userDisconnected(data.userId);
            await seatManager.leaveSeat(data.userId).catch(() => {});
            
            // Broadcast seat update to all users
            const seats = await seatManager.loadSeats();
            onlineUserManager.broadcast('table_seat_update', { seats });
            
            // 先广播给其他用户
            const onlineUsers = onlineUserManager.getOnlineUsers();
            onlineUserManager.broadcast('online_users_update', { onlineUsers }, data.userId);
            
            // 最后发送确认给当前用户
            socket.send(JSON.stringify({ event: 'logout_success' }));
            break;
        }

        case 'sit_down': {
            try {
                console.log('Received sit_down event:', data);
                const seats = await seatManager.sitDown(data.userId, data.seatNumber, data.chips);
                console.log('Sit down successful, broadcasting table_seat_update');
                onlineUserManager.broadcast('table_seat_update', { seats });
                
                // 设置庄家座位（如果是第一个玩家或当前庄家座位为空）
                const occupiedSeats = seatManager.getOccupiedSeats();
                if (occupiedSeats.length === 1 || gameStateManager.dealerSeat === 0) {
                    // 设置为当前入座的玩家
                    gameStateManager.dealerSeat = data.seatNumber;
                    console.log('Set first player as dealer:', data.seatNumber);
                    gameStateManager.broadcastGameState();
                }
            } catch (error) {
                console.error('Sit down error:', error);
                socket.send(JSON.stringify({ event: 'sit_down_failure', message: error.message }));
            }
            break;
        }

        case 'leave_seat': {
            try {
                // 获取玩家座位信息
                const leavingSeat = seatManager.getSeatByUserId(data.userId);
                const seats = await seatManager.leaveSeat(data.userId);
                onlineUserManager.broadcast('table_seat_update', { seats });
                
                // 如果离开的是庄家，切换庄家座位
                if (leavingSeat && leavingSeat.seat_number === gameStateManager.dealerSeat) {
                    const occupiedSeats = seatManager.getOccupiedSeats();
                    if (occupiedSeats.length > 0) {
                        // 按座位号排序
                        const sortedSeats = occupiedSeats.sort((a, b) => a.seat_number - b.seat_number);
                        // 找到离开座位的下一个座位
                        let nextDealerIndex = sortedSeats.findIndex(seat => seat.seat_number > leavingSeat.seat_number);
                        if (nextDealerIndex === -1) {
                            // 如果没有更大的座位号，使用第一个座位
                            nextDealerIndex = 0;
                        }
                        gameStateManager.dealerSeat = sortedSeats[nextDealerIndex].seat_number;
                        console.log('Dealer left, switching to new dealer:', gameStateManager.dealerSeat);
                        gameStateManager.broadcastGameState();
                    } else {
                        // 如果没有玩家了，重置庄家座位
                        gameStateManager.dealerSeat = 0;
                        console.log('All players left, resetting dealer seat');
                        gameStateManager.broadcastGameState();
                    }
                }
            } catch (error) {
                socket.send(JSON.stringify({ event: 'leave_seat_failure', message: error.message }));
            }
            break;
        }

        case 'request_leave_seat': {
            try {
                // 将玩家添加到下一轮开始前离开的列表
                gameStateManager.playersToLeave.add(data.userId);
                socket.send(JSON.stringify({ event: 'request_leave_seat_success', message: '将在下一轮游戏开始前离开座位' }));
            } catch (error) {
                socket.send(JSON.stringify({ event: 'request_leave_seat_failure', message: error.message }));
            }
            break;
        }

        case 'switch_seat': {
            try {
                // Check if game is in progress
                if (gameStateManager.gamePhase !== 'waiting') {
                    throw new Error('Cannot switch seats while game is in progress');
                }
                const seats = await seatManager.switchSeat(data.userId, data.newSeatNumber);
                onlineUserManager.broadcast('table_seat_update', { seats });
            } catch (error) {
                socket.send(JSON.stringify({ event: 'switch_seat_failure', message: error.message }));
            }
            break;
        }

        case 'action': {
            try {
                await gameStateManager.processAction(data.userId, data.action, data.amount);
            } catch (error) {
                socket.send(JSON.stringify({ event: 'action_failure', message: error.message }));
            }
            break;
        }

        case 'player_ready': {
            try {
                // 获取玩家座位
                const seat = seatManager.getSeatByUserId(data.userId);
                if (!seat) {
                    throw new Error('Player not found in any seat');
                }
                
                // 切换准备状态
                const newReadyState = !seat.ready;
                await seatManager.updateSeatReady(seat.seat_number, newReadyState);
                
                // 广播座位更新
                const updatedSeats = await seatManager.loadSeats();
                onlineUserManager.broadcast('table_seat_update', { seats: updatedSeats });
                
                // 检查是否可以开始游戏
                if (gameStateManager.gamePhase === 'waiting') {
                    // 统计准备的玩家数量
                    const occupiedSeats = seatManager.getOccupiedSeats();
                    const readySeats = occupiedSeats.filter(seat => seat.ready === 1);
                    
                    // 如果所有入座玩家都准备且数量大于1，开始游戏
                    if (readySeats.length === occupiedSeats.length && occupiedSeats.length > 1) {
                        await gameStateManager.startNewGame();
                    }
                }
            } catch (error) {
                socket.send(JSON.stringify({ event: 'ready_failure', message: error.message }));
            }
            break;
        }

        case 'admin_join': {
            // Add admin to online users (will update socket if already exists)
            await onlineUserManager.userConnected(socket, data.user, ip);
            
            // Send initial admin data
            const onlineUsers = onlineUserManager.getOnlineUsers();
            const gameState = gameStateManager.getGameState();
            const tableData = await adminService.getTableData();
            
            socket.send(JSON.stringify({ event: 'online_users_update', onlineUsers }));
            socket.send(JSON.stringify({ event: 'game_state_update', gameState }));
            socket.send(JSON.stringify({ event: 'table_data', data: tableData }));
            
            // Broadcast to all users that admin is online
            onlineUserManager.broadcast('online_users_update', { onlineUsers });
            break;
        }

        case 'request_table_data': {
            const tableData = await adminService.getTableData();
            socket.send(JSON.stringify({ event: 'table_data', data: tableData }));
            break;
        }

        case 'restart_game': {
            try {
                const result = await adminService.restartGame();
                socket.send(JSON.stringify({ event: 'restart_game_result', result }));
            } catch (error) {
                socket.send(JSON.stringify({ event: 'restart_game_result', result: { success: false, message: error.message } }));
            }
            break;
        }

        case 'request_game_settings': {
            const settings = await gameSettings.getAllSettings();
            socket.send(JSON.stringify({ event: 'game_settings_update', settings }));
            break;
        }

        case 'save_game_setting': {
            const { key, value } = message.data;
            const success = await gameSettings.setSetting(key, value);
            if (success) {
                // 广播设置更新给所有管理员
                const settings = await gameSettings.getAllSettings();
                onlineUserManager.broadcast('game_settings_update', { settings });
                socket.send(JSON.stringify({ event: 'save_setting_result', success: true }));
            } else {
                socket.send(JSON.stringify({ event: 'save_setting_result', success: false, message: '保存失败' }));
            }
            break;
        }
    }
}

// Initialize database and start server
async function startServer() {
    try {
        // Connect to database
        await db.connect();
        
        // Reset all seats to empty state
        await seatManager.resetAllSeats();
        
        // Reset game state
        if (gameStateManager && gameStateManager.resetGame) {
            gameStateManager.resetGame();
        }
        
        // Load initial data
        await seatManager.loadSeats();
        
        // Start server
        const PORT = process.env.PORT || 3000;
        server.listen(PORT, () => {
            console.log(`Server running on http://localhost:${PORT}`);
            console.log(`WebSocket server running on ws://localhost:${PORT}`);
        });
    } catch (error) {
        console.error('Failed to start server:', error);
        process.exit(1);
    }
}

startServer();