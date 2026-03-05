const db = require('./db');

class OnlineUserManager {
    constructor() {
        this.onlineUsers = new Map(); // userId → { socket, userInfo }
    }

    async userConnected(socket, userInfo, ip) {
        // Check if user is already online
        if (this.onlineUsers.has(userInfo.id)) {
            // Kick previous connection
            const existingUser = this.onlineUsers.get(userInfo.id);
            existingUser.socket.send(JSON.stringify({
                event: 'force_logout',
                message: 'Another login detected'
            }));
            existingUser.socket.close();
        }

        // Add to online users
        this.onlineUsers.set(userInfo.id, {
            socket,
            userInfo
        });

        // Save to database
        await db.query(
            'INSERT INTO online_sessions (user_id, socket_id, login_ip) VALUES (?, ?, ?)',
            [userInfo.id, socket.id, ip]
        );

        console.log(`User connected: ${userInfo.username} (${userInfo.id})`);
        return this.getOnlineUsers();
    }

    async userDisconnected(userId) {
        if (!this.onlineUsers.has(userId)) return;

        const user = this.onlineUsers.get(userId);
        console.log(`User disconnected: ${user.userInfo.username} (${userId})`);

        // Update database - SQLite UPDATE doesn't support ORDER BY/LIMIT
        await db.query(
            `UPDATE online_sessions SET logout_time = datetime("now"), status = "offline" 
             WHERE rowid IN (
                 SELECT rowid FROM online_sessions 
                 WHERE user_id = ? AND status = "online" 
                 ORDER BY login_time DESC LIMIT 1
             )`,
            [userId]
        );

        // Remove from online users
        this.onlineUsers.delete(userId);

        return this.getOnlineUsers();
    }

    getUserSocket(userId) {
        const user = this.onlineUsers.get(userId);
        return user ? user.socket : null;
    }

    getUserInfo(userId) {
        const user = this.onlineUsers.get(userId);
        return user ? user.userInfo : null;
    }

    getOnlineUsers() {
        return Array.from(this.onlineUsers.values()).map(u => u.userInfo);
    }

    broadcast(event, data, excludeUserId = null) {
        this.onlineUsers.forEach(({ socket, userInfo }) => {
            if (excludeUserId && userInfo.id === excludeUserId) return;
            try {
                socket.send(JSON.stringify({ event, ...data }));
            } catch (error) {
                console.error('Error broadcasting to user:', userInfo.username, error);
            }
        });
    }

    broadcastToAdmins(event, data) {
        this.onlineUsers.forEach(({ socket, userInfo }) => {
            if (userInfo.role === 'admin') {
                try {
                    socket.send(JSON.stringify({ event, ...data }));
                } catch (error) {
                    console.error('Error broadcasting to admin:', userInfo.username, error);
                }
            }
        });
    }
}

module.exports = new OnlineUserManager();