require('dotenv').config();
const sqlite3 = require('sqlite3').verbose();
const { promisify } = require('util');

class Database {
    constructor() {
        this.db = null;
        // Initialize methods with default implementations to prevent early errors
        this.get = async () => [];
        this.all = async () => [];
        this._run = async () => ({ lastID: 0, changes: 0 });
    }

    async connect() {
        try {
            // Use synchronous open to ensure db is available immediately
            this.db = new sqlite3.Database('./poker.db', sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
            
            console.log('SQLite database connected successfully');

            // Promisify database methods after db is fully initialized
            this.get = promisify(this.db.get.bind(this.db));
            this.all = promisify(this.db.all.bind(this.db));
            
            // Manually promisify run method to get access to lastID and changes
            this._run = (sql, params = []) => {
                return new Promise((resolve, reject) => {
                    this.db.run(sql, params, function(err) {
                        if (err) {
                            reject(err);
                        } else {
                            resolve({ lastID: this.lastID, changes: this.changes });
                        }
                    });
                });
            };

            // Initialize database tables
            await this.initializeTables();
        } catch (error) {
            console.error('Database initialization failed:', error);
            throw error;
        }
    }

    async initializeTables() {
        try {
            // Users table
            await this.run(`
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username VARCHAR(50) UNIQUE NOT NULL,
                    password_hash VARCHAR(255) NOT NULL,
                    role TEXT DEFAULT 'player',
                    chips INTEGER DEFAULT 1000,
                    status TEXT DEFAULT 'active',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
            `);

            // Online sessions table
            await this.run(`
                CREATE TABLE IF NOT EXISTS online_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    socket_id VARCHAR(255) NOT NULL,
                    login_ip VARCHAR(50) NOT NULL,
                    login_time DATETIME DEFAULT CURRENT_TIMESTAMP,
                    logout_time DATETIME,
                    status TEXT DEFAULT 'online',
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
            `);

            // Poker tables table
            await this.run(`
                CREATE TABLE IF NOT EXISTS poker_tables (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name VARCHAR(100) NOT NULL,
                    max_seats INTEGER DEFAULT 12,
                    small_blind INTEGER DEFAULT 10,
                    big_blind INTEGER DEFAULT 20,
                    status TEXT DEFAULT 'waiting',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
            `);

            // Table seats table
            await this.run(`
                CREATE TABLE IF NOT EXISTS table_seats (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    table_id INTEGER NOT NULL,
                    seat_number INTEGER NOT NULL,
                    user_id INTEGER,
                    current_chips INTEGER DEFAULT 0,
                    status TEXT DEFAULT 'empty',
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (table_id) REFERENCES poker_tables(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
                    UNIQUE(table_id, seat_number)
                );
            `);

            // Game records table
            await this.run(`
                CREATE TABLE IF NOT EXISTS game_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    table_id INTEGER NOT NULL,
                    start_time DATETIME DEFAULT CURRENT_TIMESTAMP,
                    end_time DATETIME,
                    dealer_seat INTEGER NOT NULL,
                    total_pot INTEGER DEFAULT 0,
                    status TEXT DEFAULT 'running',
                    FOREIGN KEY (table_id) REFERENCES poker_tables(id) ON DELETE CASCADE
                );
            `);

            // Round actions table
            await this.run(`
                CREATE TABLE IF NOT EXISTS round_actions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    game_id INTEGER NOT NULL,
                    user_id INTEGER NOT NULL,
                    seat_number INTEGER NOT NULL,
                    phase VARCHAR(20) NOT NULL,
                    action VARCHAR(20) NOT NULL,
                    amount INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (game_id) REFERENCES game_records(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
            `);

            // Chip logs table
            await this.run(`
                CREATE TABLE IF NOT EXISTS chip_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    change_amount INTEGER NOT NULL,
                    reason VARCHAR(100) NOT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
            `);

            // Game settings table
            await this.run(`
                CREATE TABLE IF NOT EXISTS game_settings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    setting_key VARCHAR(50) UNIQUE NOT NULL,
                    setting_value TEXT NOT NULL,
                    description VARCHAR(100),
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
            `);

            // Insert default game settings
            await this.run(
                'INSERT OR IGNORE INTO game_settings (setting_key, setting_value, description) VALUES ("action_timeout", "30", "玩家操作超时时间（秒）");'
            );
            await this.run(
                'INSERT OR IGNORE INTO game_settings (setting_key, setting_value, description) VALUES ("small_blind", "10", "小盲注金额");'
            );
            await this.run(
                'INSERT OR IGNORE INTO game_settings (setting_key, setting_value, description) VALUES ("big_blind", "20", "大盲注金额");'
            );

            // Insert default table
            await this.run(
                'INSERT OR IGNORE INTO poker_tables (id, name, max_seats, small_blind, big_blind) VALUES (1, "Main Table", 12, 10, 20);'
            );

            // Insert default seats
            for (let i = 1; i <= 12; i++) {
                await this.run(
                    'INSERT OR IGNORE INTO table_seats (table_id, seat_number) VALUES (1, ?);',
                    [i]
                );
            }

            // Insert default admin user with password "hades"
            await this.run(
                'INSERT OR IGNORE INTO users (username, password_hash, role, chips) VALUES ("admin", "$2b$10$1w4Ag8mD8VDBbLDz1Zj51.oX0ShO8r82dFDnLMFm7jPfkSYP1vsM.", "admin", 10000);'
            );

            console.log('Database tables initialized successfully');
        } catch (error) {
            console.error('Error initializing tables:', error);
            throw error;
        }
    }

    async query(sql, params = []) {
        try {
            return await this.all(sql, params);
        } catch (error) {
            console.error('Database query failed:', error);
            throw error;
        }
    }

    async run(sql, params = []) {
        try {
            return await this._run(sql, params);
        } catch (error) {
            console.error('Database run failed:', error);
            throw error;
        }
    }

    async close() {
        if (this.db) {
            this.db.close((err) => {
                if (err) {
                    console.error('Error closing database:', err.message);
                } else {
                    console.log('Database connection closed');
                }
            });
        }
    }
}

module.exports = new Database();