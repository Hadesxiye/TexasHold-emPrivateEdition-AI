CREATE DATABASE IF NOT EXISTS poker_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE poker_db;

-- Users table
CREATE TABLE IF NOT EXISTS users (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('player', 'admin') DEFAULT 'player',
    chips BIGINT DEFAULT 1000,
    status ENUM('active', 'disabled') DEFAULT 'active',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- Online sessions table
CREATE TABLE IF NOT EXISTS online_sessions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    socket_id VARCHAR(255) NOT NULL,
    login_ip VARCHAR(50) NOT NULL,
    login_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    logout_time DATETIME,
    status ENUM('online', 'offline') DEFAULT 'online',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Poker tables table
CREATE TABLE IF NOT EXISTS poker_tables (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    max_seats INT DEFAULT 12,
    small_blind BIGINT DEFAULT 10,
    big_blind BIGINT DEFAULT 20,
    status ENUM('waiting', 'playing') DEFAULT 'waiting',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Table seats table
CREATE TABLE IF NOT EXISTS table_seats (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    table_id BIGINT NOT NULL,
    seat_number INT NOT NULL,
    user_id BIGINT,
    current_chips BIGINT DEFAULT 0,
    status ENUM('empty', 'occupied', 'folded', 'allin') DEFAULT 'empty',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (table_id) REFERENCES poker_tables(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE KEY unique_seat (table_id, seat_number)
);

-- Game records table
CREATE TABLE IF NOT EXISTS game_records (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    table_id BIGINT NOT NULL,
    start_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    end_time DATETIME,
    dealer_seat INT NOT NULL,
    total_pot BIGINT DEFAULT 0,
    status ENUM('running', 'finished') DEFAULT 'running',
    FOREIGN KEY (table_id) REFERENCES poker_tables(id) ON DELETE CASCADE
);

-- Round actions table
CREATE TABLE IF NOT EXISTS round_actions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    game_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    seat_number INT NOT NULL,
    phase VARCHAR(20) NOT NULL,
    action VARCHAR(20) NOT NULL,
    amount BIGINT DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (game_id) REFERENCES game_records(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Chip logs table
CREATE TABLE IF NOT EXISTS chip_logs (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT NOT NULL,
    change_amount BIGINT NOT NULL,
    reason VARCHAR(100) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Insert default table
INSERT INTO poker_tables (name, max_seats, small_blind, big_blind) VALUES ('Main Table', 12, 10, 20) ON DUPLICATE KEY UPDATE id=id;

-- Insert default seats
INSERT INTO table_seats (table_id, seat_number) VALUES 
(1, 1), (1, 2), (1, 3), (1, 4), (1, 5), (1, 6),
(1, 7), (1, 8), (1, 9), (1, 10), (1, 11), (1, 12)
ON DUPLICATE KEY UPDATE id=id;

-- Insert default admin user
INSERT INTO users (username, password_hash, role, chips) VALUES ('admin', '$2b$10$S7kX7x4Z2q5W3e2r1t0y9u8i7o6p5a4s3d2f1g0h9j8k7l6z5', 'admin', 10000) ON DUPLICATE KEY UPDATE id=id;