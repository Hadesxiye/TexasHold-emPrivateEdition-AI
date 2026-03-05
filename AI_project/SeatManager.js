const db = require('./db');
const userAuthService = require('./UserAuthService');
const gameLogger = require('./GameLogger');

class SeatManager {
    constructor() {
        this.tableId = 1; // Only one table in the system
        this.seats = [];
        this.loadSeats();
    }

    async loadSeats() {
        this.seats = await db.query(`
            SELECT ts.*, u.username 
            FROM table_seats ts 
            LEFT JOIN users u ON ts.user_id = u.id 
            WHERE ts.table_id = ? 
            ORDER BY ts.seat_number
        `, [this.tableId]);
        return this.seats;
    }

    async sitDown(userId, seatNumber, chips) {
        // Check if seat exists and is empty
        const seat = await db.query(
            'SELECT * FROM table_seats WHERE table_id = ? AND seat_number = ?',
            [this.tableId, seatNumber]
        );

        if (seat.length === 0) {
            throw new Error('Invalid seat number');
        }

        if (seat[0].user_id !== null) {
            throw new Error('Seat already occupied');
        }

        // Get user info
        const user = await userAuthService.getUserById(userId);

        // Check if user has enough chips
        if (user.chips < chips) {
            throw new Error('Insufficient chips');
        }
        
        // Get big blind amount from GameStateManager
        const gameStateManager = require('./GameStateManager');
        const bigBlindAmount = gameStateManager.bigBlindAmount || 20;
        
        // Check if user's total chips are greater than big blind
        if (user.chips <= bigBlindAmount) {
            throw new Error(`总筹码必须大于大盲(${bigBlindAmount})才能入座`);
        }

        // Update seat
        await db.query(
            'UPDATE table_seats SET user_id = ?, current_chips = ?, status = "occupied", ready = 0 WHERE table_id = ? AND seat_number = ?',
            [userId, chips, this.tableId, seatNumber]
        );

        // Deduct chips from user
        await userAuthService.updateUserChips(userId, -chips, 'Sit down at table');

        // Log player sit down
        gameLogger.logPlayerSit(userId, user.username, seatNumber, chips);

        // Reload seats
        await this.loadSeats();

        return this.seats;
    }

    async leaveSeat(userId) {
        // Find seat by user
        const seat = await db.query(
            'SELECT * FROM table_seats WHERE table_id = ? AND user_id = ?',
            [this.tableId, userId]
        );

        if (seat.length === 0) {
            return this.seats; // User not found at any seat, return current seats
        }

        const seatInfo = seat[0];
        const seatNumber = seatInfo.seat_number;
        const chips = seatInfo.current_chips;

        // Clear seat
        await db.query(
            'UPDATE table_seats SET user_id = NULL, current_chips = 0, status = "empty" WHERE table_id = ? AND seat_number = ?',
            [this.tableId, seatNumber]
        );

        // Get user info for logging
        const user = await userAuthService.getUserById(userId);
        
        // Return chips to user
        if (chips > 0) {
            await userAuthService.updateUserChips(userId, chips, 'Leave table');
        }

        // Log player leave
        gameLogger.logPlayerLeave(userId, user.username, seatNumber);

        // Reload seats
        await this.loadSeats();

        // Check if all seats are empty
        const occupiedSeats = this.getOccupiedSeats();
        if (occupiedSeats.length === 0) {
            // Reset game state if no players left
            const gameStateManager = require('./GameStateManager');
            if (gameStateManager.gamePhase !== 'waiting') {
                // End current game if it's running
                await gameStateManager.endGame().catch(() => {});
            }
        }

        return this.seats;
    }

    async switchSeat(userId, newSeatNumber) {
        // Find user's current seat
        const currentSeat = await db.query(
            'SELECT * FROM table_seats WHERE table_id = ? AND user_id = ?',
            [this.tableId, userId]
        );

        if (currentSeat.length === 0) {
            throw new Error('User not found at any seat');
        }

        // Check if new seat exists and is empty
        const newSeat = await db.query(
            'SELECT * FROM table_seats WHERE table_id = ? AND seat_number = ?',
            [this.tableId, newSeatNumber]
        );

        if (newSeat.length === 0) {
            throw new Error('Invalid seat number');
        }

        if (newSeat[0].user_id !== null) {
            throw new Error('New seat already occupied');
        }

        const currentSeatInfo = currentSeat[0];
        const chips = currentSeatInfo.current_chips;

        // Clear current seat
        await db.query(
            'UPDATE table_seats SET user_id = NULL, current_chips = 0, status = "empty" WHERE table_id = ? AND seat_number = ?',
            [this.tableId, currentSeatInfo.seat_number]
        );

        // Move to new seat with same chips
        await db.query(
            'UPDATE table_seats SET user_id = ?, current_chips = ?, status = "occupied" WHERE table_id = ? AND seat_number = ?',
            [userId, chips, this.tableId, newSeatNumber]
        );

        // Reload seats
        await this.loadSeats();

        return this.seats;
    }

    async updateSeatChips(seatNumber, amount) {
        // Update seat chips
        await db.query(
            'UPDATE table_seats SET current_chips = current_chips + ? WHERE table_id = ? AND seat_number = ?',
            [amount, this.tableId, seatNumber]
        );

        // Reload seats
        await this.loadSeats();

        return this.seats;
    }

    async updateSeatStatus(seatNumber, status) {
        // Update seat status
        await db.query(
            'UPDATE table_seats SET status = ? WHERE table_id = ? AND seat_number = ?',
            [status, this.tableId, seatNumber]
        );

        // Reload seats
        await this.loadSeats();

        return this.seats;
    }

    async updateSeatReady(seatNumber, ready) {
        // Get seat info for logging
        const seat = this.getSeatByNumber(seatNumber);
        if (seat && seat.user_id) {
            const user = await userAuthService.getUserById(seat.user_id);
            if (user) {
                // Log ready status change
                gameLogger.logPlayerReady(seat.user_id, user.username, seatNumber, ready);
            }
        }
        
        // Update seat ready status
        await db.query(
            'UPDATE table_seats SET ready = ? WHERE table_id = ? AND seat_number = ?',
            [ready ? 1 : 0, this.tableId, seatNumber]
        );

        // Reload seats
        await this.loadSeats();

        return this.seats;
    }

    getOccupiedSeats() {
        return this.seats.filter(seat => seat.user_id !== null);
    }

    getSeatByUserId(userId) {
        return this.seats.find(seat => seat.user_id === userId) || null;
    }

    getSeatByNumber(seatNumber) {
        return this.seats.find(seat => seat.seat_number === seatNumber) || null;
    }
    
    async resetAllSeats() {
        // Get all occupied seats
        const occupiedSeats = await db.query(
            'SELECT * FROM table_seats WHERE table_id = ? AND user_id IS NOT NULL',
            [this.tableId]
        );
        
        // Return chips to all users
        for (const seat of occupiedSeats) {
            if (seat.current_chips > 0) {
                await userAuthService.updateUserChips(seat.user_id, seat.current_chips, 'Server restart - return chips');
            }
        }
        
        // Reset all seats to empty state
        await db.query(
            'UPDATE table_seats SET user_id = NULL, current_chips = 0, status = "empty", ready = 0 WHERE table_id = ?',
            [this.tableId]
        );
        
        // Reload seats
        await this.loadSeats();
        
        console.log('All seats have been reset');
        
        return this.seats;
    }
}

module.exports = new SeatManager();