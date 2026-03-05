const bcrypt = require('bcrypt');
const db = require('./db');

class UserAuthService {
    constructor() {
        this.saltRounds = 10;
    }

    async register(username, password, role = 'player') {
        // Check if username already exists
        const existingUsers = await db.query('SELECT * FROM users WHERE username = ?', [username]);
        if (existingUsers.length > 0) {
            throw new Error('Username already exists');
        }

        // Hash password
        const passwordHash = await bcrypt.hash(password, this.saltRounds);

        // Create user
        const result = await db.run(
            'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
            [username, passwordHash, role]
        );

        return { id: result.lastID, username, role };
    }

    async login(username, password) {
        // Find user by username
        const users = await db.query('SELECT * FROM users WHERE username = ? AND status = "active"', [username]);
        if (users.length === 0) {
            throw new Error('Invalid username or password');
        }

        const user = users[0];

        // Verify password
        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) {
            throw new Error('Invalid username or password');
        }

        // Return user info (excluding password hash)
        return {
            id: user.id,
            username: user.username,
            role: user.role,
            chips: user.chips,
            status: user.status
        };
    }

    async getUserById(userId) {
        const users = await db.query('SELECT * FROM users WHERE id = ?', [userId]);
        if (users.length === 0) {
            throw new Error('User not found');
        }

        const user = users[0];
        return {
            id: user.id,
            username: user.username,
            role: user.role,
            chips: user.chips,
            status: user.status
        };
    }

    async updateUserChips(userId, amount, reason) {
        // Update user chips
        await db.query(
            'UPDATE users SET chips = chips + ? WHERE id = ?',
            [amount, userId]
        );

        // Log chip change
        await db.query(
            'INSERT INTO chip_logs (user_id, change_amount, reason) VALUES (?, ?, ?)',
            [userId, amount, reason]
        );

        // Get updated user
        return this.getUserById(userId);
    }

    async isAdmin(userId) {
        const user = await this.getUserById(userId);
        return user.role === 'admin';
    }
}

module.exports = new UserAuthService();