const db = require('./db');
const onlineUserManager = require('./OnlineUserManager');
const gameStateManager = require('./GameStateManager');
const seatManager = require('./SeatManager');

class AdminService {
    constructor() {
    }

    async getOnlineUsers() {
        return onlineUserManager.getOnlineUsers();
    }

    async getCurrentGameState() {
        return gameStateManager.getGameState();
    }

    async getTableData() {
        return {
            seats: await seatManager.loadSeats(),
            gameState: gameStateManager.getGameState()
        };
    }

    async getAllUsers() {
        return await db.query('SELECT * FROM users');
    }

    async getAllSessions() {
        return await db.query('SELECT * FROM online_sessions ORDER BY login_time DESC');
    }

    async getAllGames() {
        return await db.query('SELECT * FROM game_records ORDER BY start_time DESC');
    }

    async getAllActions(gameId) {
        if (gameId) {
            return await db.query('SELECT * FROM round_actions WHERE game_id = ? ORDER BY created_at', [gameId]);
        }
        return await db.query('SELECT * FROM round_actions ORDER BY created_at DESC LIMIT 100');
    }

    async getAllChipLogs(userId) {
        if (userId) {
            return await db.query('SELECT * FROM chip_logs WHERE user_id = ? ORDER BY created_at DESC', [userId]);
        }
        return await db.query('SELECT * FROM chip_logs ORDER BY created_at DESC LIMIT 100');
    }

    async getUserStats(userId) {
        const user = await db.query('SELECT * FROM users WHERE id = ?', [userId]);
        const chipLogs = await this.getAllChipLogs(userId);
        const gamesPlayed = await db.query(
            'SELECT COUNT(DISTINCT game_id) as count FROM round_actions WHERE user_id = ?',
            [userId]
        );

        return {
            user: user[0],
            chipLogs,
            gamesPlayed: gamesPlayed[0].count
        };
    }

    async restartGame() {
        try {
            // 结束当前游戏（如果有的话）
            if (gameStateManager.gamePhase !== 'waiting') {
                await gameStateManager.endGame();
            }

            // 清理所有座位上的玩家
            const seats = await seatManager.loadSeats();
            for (const seat of seats) {
                if (seat.user_id) {
                    await seatManager.leaveSeat(seat.user_id);
                }
            }

            // 重置游戏状态
            gameStateManager.gamePhase = 'waiting';
            gameStateManager.currentGame = null;
            gameStateManager.pot = 0;
            gameStateManager.currentBet = 0;
            gameStateManager.communityCards = [];
            gameStateManager.holeCards.clear();
            gameStateManager.playersInHand = [];
            gameStateManager.playersToLeave.clear();

            // 广播更新
            gameStateManager.broadcastGameState();
            const seatsData = await seatManager.loadSeats();
            onlineUserManager.broadcast('table_seat_update', { seats: seatsData });

            return { success: true, message: '游戏已成功重启' };
        } catch (error) {
            console.error('重启游戏失败:', error);
            return { success: false, message: '重启游戏失败: ' + error.message };
        }
    }
}

module.exports = new AdminService();