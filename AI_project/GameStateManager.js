const db = require('./db');
const seatManager = require('./SeatManager');
const pokerEngine = require('./PokerEngine');
const onlineUserManager = require('./OnlineUserManager');
const gameLogger = require('./GameLogger');
const gameSettings = require('./GameSettings');

class GameStateManager {
    constructor() {
        this.currentGame = null;
        this.gamePhase = 'waiting'; // waiting, preflop, flop, turn, river, showdown, settle
        this.currentPlayerIndex = 0;
        this.communityCards = [];
        this.pot = 0;
        this.currentBet = 0;
        this.currentMaxBet = 0;
        this.minRaise = 0;
        this.holeCards = new Map(); // userId → [card1, card2]
        this.playersInHand = [];
        this.dealerSeat = 1;
        this.lastActionTime = Date.now();
        this.smallBlindAmount = 10;
        this.bigBlindAmount = 20;
        this.playersToLeave = new Set(); // 跟踪想要在下一轮开始前离开的玩家
        this.actionTimeout = null; // 操作超时定时器
        this.countdownInterval = null; // 倒计时广播定时器
        this.currentCountdown = 0; // 当前倒计时值
    }

    async startNewGame() {
        const occupiedSeats = seatManager.getOccupiedSeats();
        const readySeats = occupiedSeats.filter(seat => seat.ready === 1);
        
        if (readySeats.length < 2) {
            return false; // Not enough ready players to start a game
        }
        
        // Ensure dealer seat is an occupied and ready seat
        const readySeatNumbers = readySeats.map(seat => seat.seat_number);
        if (!readySeatNumbers.includes(this.dealerSeat) || this.dealerSeat === 0) {
            // If dealer seat is not ready or reset, use first ready seat
            this.dealerSeat = readySeatNumbers[0];
        }

        // Create new game record
        const result = await db.run(
            'INSERT INTO game_records (table_id, dealer_seat) VALUES (?, ?)',
            [1, this.dealerSeat]
        );

        this.currentGame = {
            id: result.lastID,
            start_time: new Date(),
            dealer_seat: this.dealerSeat,
            total_pot: 0,
            status: 'running'
        };

        // Update game phase
        this.gamePhase = 'preflop';
        this.pot = 0;
        this.currentBet = 0;
        this.currentMaxBet = 0;
        this.minRaise = this.bigBlindAmount;
        this.communityCards = [];
        this.holeCards.clear();
        
        // 记录游戏开始
        gameLogger.logGameStart();
        gameLogger.logGamePhaseChange('preflop'); // 翻牌前

        // Get active players (only ready ones)
        this.playersInHand = readySeats.map(seat => ({
            seatNumber: seat.seat_number,
            userId: seat.user_id,
            chips: seat.current_chips,
            currentBet: 0,
            chipsInPlay: 0,
            totalBet: 0,
            folded: false,
            allIn: false,
            hasActedThisRound: false,
            isDealer: seat.seat_number === this.dealerSeat,
            isSmallBlind: false,
            isBigBlind: false
        }));

        // Deal cards
        const { hands, communityCards } = pokerEngine.dealCards(this.playersInHand.length);
        this.communityCards = communityCards;

        for (let i = 0; i < this.playersInHand.length; i++) {
            const player = this.playersInHand[i];
            this.holeCards.set(player.userId, hands[i]);
        }

        // Notify all players of their hole cards
        for (const player of this.playersInHand) {
            const socket = onlineUserManager.getUserSocket(player.userId);
            if (socket) {
                const holeCards = this.holeCards.get(player.userId);
                socket.send(JSON.stringify({
                    event: 'hole_cards',
                    data: {
                        holeCards: holeCards
                    }
                }));
            }
        }

        // Post blinds
        await this.postBlinds();

        // Find dealer index
        const dealerIndex = this.playersInHand.findIndex(p => p.isDealer);
        
        // Set current player to first player after big blind for preflop
        const smallBlindIndex = this.playersInHand.findIndex(p => p.isSmallBlind);
        const bigBlindIndex = this.playersInHand.findIndex(p => p.isBigBlind);
        this.currentPlayerIndex = this.getNextActivePlayerIndex(bigBlindIndex);

        // Update game state in database
        await this.updateGameState();

        // Broadcast seat updates to all players (important: do this before game state)
        const seats = await seatManager.loadSeats();
        onlineUserManager.broadcast('table_seat_update', { seats });

        // Broadcast game state
        this.broadcastGameState();

        // Notify current player it's their turn
        this.notifyCurrentPlayer();

        return this.getGameState();
    }

    async postBlinds() {
        // Find dealer index among active players
        const dealerIndex = this.playersInHand.findIndex(p => p.isDealer);
        
        if (dealerIndex === -1) {
            throw new Error('Dealer not found among active players');
        }
        
        // Small blind is next active player after dealer
        const smallBlindIndex = (dealerIndex + 1) % this.playersInHand.length;
        
        // Big blind is next active player after small blind
        const bigBlindIndex = (smallBlindIndex + 1) % this.playersInHand.length;
        
        // Update player objects with blind flags
        this.playersInHand[smallBlindIndex].isSmallBlind = true;
        this.playersInHand[bigBlindIndex].isBigBlind = true;
        
        // Post small blind
        await this.postBlind(smallBlindIndex, this.smallBlindAmount);
        
        // Post big blind
        await this.postBlind(bigBlindIndex, this.bigBlindAmount);
        
        // Set current max bet to big blind amount
        this.currentMaxBet = this.bigBlindAmount;
        
        // Set min raise to big blind amount
        this.minRaise = this.bigBlindAmount;
        
        // Log actions to database
        await this.logAction(this.playersInHand[smallBlindIndex].userId, this.playersInHand[smallBlindIndex].seatNumber, 'preflop', 'small_blind', this.smallBlindAmount);
        await this.logAction(this.playersInHand[bigBlindIndex].userId, this.playersInHand[bigBlindIndex].seatNumber, 'preflop', 'big_blind', this.bigBlindAmount);
        
        // 记录盲注操作到游戏日志
        const smallBlindPlayer = this.playersInHand[smallBlindIndex];
        const bigBlindPlayer = this.playersInHand[bigBlindIndex];
        const smallBlindUsername = onlineUserManager.getUserInfo(smallBlindPlayer.userId)?.username || '玩家';
        const bigBlindUsername = onlineUserManager.getUserInfo(bigBlindPlayer.userId)?.username || '玩家';
        
        // 获取盲注玩家的座位信息
        const smallBlindSeat = seatManager.getSeatByNumber(smallBlindPlayer.seatNumber);
        const bigBlindSeat = seatManager.getSeatByNumber(bigBlindPlayer.seatNumber);
        
        gameLogger.logBlindAction(
            smallBlindPlayer.userId, 
            smallBlindUsername, 
            smallBlindPlayer.seatNumber, 
            '小盲', 
            this.smallBlindAmount,
            smallBlindSeat.current_chips,
            smallBlindPlayer.currentBet,
            smallBlindPlayer.chipsInPlay
        );
        gameLogger.logBlindAction(
            bigBlindPlayer.userId, 
            bigBlindUsername, 
            bigBlindPlayer.seatNumber, 
            '大盲', 
            this.bigBlindAmount,
            bigBlindSeat.current_chips,
            bigBlindPlayer.currentBet,
            bigBlindPlayer.chipsInPlay
        );
        
        // Broadcast blind actions to all players
        this.broadcastAction(this.playersInHand[smallBlindIndex].userId, this.playersInHand[smallBlindIndex].seatNumber, 'small_blind', this.smallBlindAmount);
        this.broadcastAction(this.playersInHand[bigBlindIndex].userId, this.playersInHand[bigBlindIndex].seatNumber, 'big_blind', this.bigBlindAmount);
        
        // Broadcast seat updates to all players
        const seats = await seatManager.loadSeats();
        onlineUserManager.broadcast('table_seat_update', { seats });
        
        // Broadcast game state to all players
        this.broadcastGameState();
    }
    
    resetGame() {
        // Reset all game state
        this.currentGame = null;
        this.gamePhase = 'waiting';
        this.communityCards = [];
        this.holeCards.clear();
        this.playersInHand = [];
        this.pot = 0;
        this.currentBet = 0;
        this.currentMaxBet = 0;
        this.minRaise = 0;
        this.currentPlayerIndex = null;
        this.dealerSeat = 0;
        this.playersToLeave.clear();
        
        console.log('Game state has been reset');
    }
    
    async postBlind(playerIndex, amount) {
        const player = this.playersInHand[playerIndex];
        const seat = seatManager.getSeatByNumber(player.seatNumber);
        
        // Check if player has enough chips
        const actualAmount = Math.min(amount, seat.current_chips);
        
        // Update player's current bet
        player.currentBet = actualAmount;
        player.chipsInPlay += actualAmount;
        player.totalBet += actualAmount;
        
        // Update seat chips
        await seatManager.updateSeatChips(player.seatNumber, -actualAmount);
        
        // Update pot
        this.pot += actualAmount;
        
        // Check if player is all-in
        if (seat.current_chips - actualAmount <= 0) {
            player.allIn = true;
            await seatManager.updateSeatStatus(player.seatNumber, 'allin');
        }
    }

    async processAction(userId, action, amount = 0) {
        // 清除操作倒计时
        this.clearActionTimeout();
        
        const playerIndex = this.playersInHand.findIndex(p => p.userId === userId);
        if (playerIndex === -1) {
            throw new Error('Player not in current hand');
        }

        const player = this.playersInHand[playerIndex];
        const seat = seatManager.getSeatByNumber(player.seatNumber);

        // Check if it's the player's turn
        if (this.currentPlayerIndex !== playerIndex) {
            throw new Error('Not your turn');
        }

        // 实际操作金额
        let actualAmount = 0;
        
        // 获取玩家用户名
        const username = onlineUserManager.getUserInfo(userId)?.username || '玩家';
        
        // Process different actions
        switch (action) {
            case 'fold':
                player.folded = true;
                await seatManager.updateSeatStatus(player.seatNumber, 'folded');
                actualAmount = 0;
                await this.logAction(userId, player.seatNumber, this.gamePhase, 'fold', actualAmount);
                this.logPlayerAction(userId, username, player, seat, '弃牌', actualAmount);
                break;

            case 'check':
                // Check is only allowed if player's current bet equals current max bet
                if (player.currentBet !== this.currentMaxBet) {
                    throw new Error('Cannot check - you need to call or raise');
                }
                actualAmount = 0;
                await this.logAction(userId, player.seatNumber, this.gamePhase, 'check', actualAmount);
                this.logPlayerAction(userId, username, player, seat, '过牌', actualAmount);
                break;

            case 'call':
                const callAmount = Math.max(0, this.currentMaxBet - player.currentBet);
                if (callAmount > 0) {
                    // Check if player has enough chips for call
                    if (callAmount > seat.current_chips) {
                        // Player goes all-in
                        await this.processAllIn(playerIndex);
                        actualAmount = seat.current_chips;
                        this.logPlayerAction(userId, username, player, seat, '全压', actualAmount);
                    } else {
                        await this.processBet(playerIndex, callAmount);
                        actualAmount = callAmount;
                        this.logPlayerAction(userId, username, player, seat, '跟注', actualAmount);
                    }
                } else {
                    this.logPlayerAction(userId, username, player, seat, '过牌', actualAmount);
                }
                await this.logAction(userId, player.seatNumber, this.gamePhase, 'call', actualAmount);
                break;

            case 'bet':
                // Bet is only allowed if no one has bet yet (currentMaxBet is 0)
                if (this.currentMaxBet !== 0) {
                    throw new Error('Cannot bet - you need to call or raise');
                }
                // Validate bet amount
                if (amount < this.minRaise || amount > seat.current_chips) {
                    throw new Error('Invalid bet amount');
                }
                await this.processBet(playerIndex, amount);
                actualAmount = amount;
                // Update current max bet and min raise
                this.currentMaxBet = amount;
                this.minRaise = amount;
                await this.logAction(userId, player.seatNumber, this.gamePhase, 'bet', actualAmount);
                this.logPlayerAction(userId, username, player, seat, '下注', actualAmount);
                break;

            case 'raise':
                // Calculate raise amount needed
                const requiredRaiseAmount = this.currentMaxBet + this.minRaise;
                // Validate raise amount
                if (amount < requiredRaiseAmount || amount > seat.current_chips + player.currentBet) {
                    throw new Error('Invalid raise amount');
                }
                // Calculate actual bet amount (difference between new amount and current bet)
                const raiseBetAmount = amount - player.currentBet;
                await this.processBet(playerIndex, raiseBetAmount);
                actualAmount = raiseBetAmount;
                // Update current max bet and min raise
                const oldMaxBet = this.currentMaxBet;
                this.currentMaxBet = amount;
                this.minRaise = amount - oldMaxBet;
                await this.logAction(userId, player.seatNumber, this.gamePhase, 'raise', actualAmount);
                this.logPlayerAction(userId, username, player, seat, '加注', actualAmount);
                break;

            case 'allin':
                await this.processAllIn(playerIndex);
                actualAmount = seat.current_chips;
                await this.logAction(userId, player.seatNumber, this.gamePhase, 'allin', actualAmount);
                this.logPlayerAction(userId, username, player, seat, '全压', actualAmount);
                break;

            default:
                throw new Error('Invalid action');
        }

        // Mark player as having acted this round
        player.hasActedThisRound = true;

        // Move to next player
        const nextIndex = this.getNextActivePlayerIndex();
        if (nextIndex === null) {
            // Check if only one player remains
            const activePlayers = this.playersInHand.filter(p => !p.folded);
            if (activePlayers.length <= 1) {
                // Showdown immediately if only one player left
                this.gamePhase = 'showdown';
                await this.showdown();
            } else {
                // Round is complete, move to next phase
                await this.nextPhase();
            }
        } else {
            this.currentPlayerIndex = nextIndex;
        }

        // Update game state
        await this.updateGameState();
        
        // Broadcast game state and action
        this.broadcastGameState();
        this.broadcastAction(userId, player.seatNumber, action, actualAmount);
        
        // Broadcast seat updates to all players
        const seats = await seatManager.loadSeats();
        onlineUserManager.broadcast('table_seat_update', { seats });
        
        // Notify next player after broadcasting game state
        if (nextIndex !== null) {
            this.notifyCurrentPlayer();
        }

        return this.getGameState();
    }
    
    async processAllIn(playerIndex) {
        const player = this.playersInHand[playerIndex];
        const seat = seatManager.getSeatByNumber(player.seatNumber);
        
        const allInAmount = seat.current_chips;
        await this.processBet(playerIndex, allInAmount);
        
        player.allIn = true;
        await seatManager.updateSeatStatus(player.seatNumber, 'allin');
        
        // Update current max bet if allin amount is higher
        if (player.currentBet > this.currentMaxBet) {
            this.currentMaxBet = player.currentBet;
            // Min raise remains the same unless all-in is a full raise
            if (player.currentBet - (this.currentMaxBet - this.minRaise) >= this.minRaise) {
                this.minRaise = player.currentBet - (this.currentMaxBet - this.minRaise);
            }
        }
    }

    async processBet(playerIndex, amount) {
        const player = this.playersInHand[playerIndex];
        const seat = seatManager.getSeatByNumber(player.seatNumber);

        if (amount > seat.current_chips) {
            throw new Error('Insufficient chips');
        }

        // Update player's bet information
        player.currentBet += amount;
        player.chipsInPlay += amount;
        player.totalBet += amount;

        // Update seat chips
        await seatManager.updateSeatChips(player.seatNumber, -amount);

        // Update pot
        this.pot += amount;
    }

    async nextPhase() {
        // Reset betting state for new phase
        this.resetAllPlayersCurrentBet();
        this.currentMaxBet = 0;
        this.minRaise = this.bigBlindAmount;
        
        switch (this.gamePhase) {
            case 'preflop':
                this.gamePhase = 'flop';
                gameLogger.logGamePhaseChange('flop'); // 翻牌
                break;
            case 'flop':
                this.gamePhase = 'turn';
                gameLogger.logGamePhaseChange('turn'); // 转牌
                break;
            case 'turn':
                this.gamePhase = 'river';
                gameLogger.logGamePhaseChange('river'); // 河牌
                break;
            case 'river':
                this.gamePhase = 'showdown';
                gameLogger.logGamePhaseChange('showdown'); // 摊牌
                await this.showdown();
                return;
            default:
                return;
        }

        // 广播游戏状态更新
        this.broadcastGameState();
        
        // 广播座位更新
        const seats = await seatManager.loadSeats();
        onlineUserManager.broadcast('table_seat_update', { seats });
        
        // 检查是否所有玩家都all in或弃牌
        const activePlayers = this.playersInHand.filter(p => !p.folded);
        const allAllIn = activePlayers.every(p => p.allIn);
        
        if (allAllIn) {
            // 所有玩家都all in，每个阶段停留2秒增加仪式感
            await new Promise(resolve => setTimeout(resolve, 2000));
            await this.nextPhase();
            return;
        }

        // Find dealer index
        const dealerIndex = this.playersInHand.findIndex(p => p.isDealer);
        
        // Find first active player after dealer
        let nextIndex = (dealerIndex + 1) % this.playersInHand.length;
        let checkedCount = 0;
        
        while (checkedCount < this.playersInHand.length) {
            const player = this.playersInHand[nextIndex];
            if (!player.folded && !player.allIn) {
                this.currentPlayerIndex = nextIndex;
                
                this.notifyCurrentPlayer();
                return;
            }
            nextIndex = (nextIndex + 1) % this.playersInHand.length;
            checkedCount++;
        }
        
        // If all players are folded or all-in, move to next phase
        await this.nextPhase();
    }
    
    resetAllPlayersCurrentBet() {
        // Reset current bet for all players, but keep chipsInPlay for pot calculation
        for (const player of this.playersInHand) {
            player.currentBet = 0;
            player.hasActedThisRound = false;
        }
    }

    async showdown() {
        // Get remaining active players
        const activePlayers = this.playersInHand.filter(p => !p.folded);
        
        if (activePlayers.length === 1) {
            // Only one player remaining, they win automatically
            await this.settlePot([activePlayers[0]], this.pot);
        } else {
            // Compare hands and determine winners
            const playersWithHands = activePlayers.map(player => ({
                ...player,
                holeCards: this.holeCards.get(player.userId),
                communityCards: this.communityCards
            }));

            const pots = pokerEngine.calculatePots(playersWithHands);
            
            // 记录所有奖池的结算信息
            const allSettlements = [];
            
            for (const pot of pots) {
                // 为每个奖池创建结算信息
                const potSettlement = {
                    potSize: pot.size,
                    winners: pot.winners.map(w => ({
                        seatNumber: w.seatNumber,
                        userId: w.userId,
                        username: onlineUserManager.getUserInfo(w.userId)?.username || '玩家',
                        wonAmount: pot.winningAmount,
                        handRank: w.handRank
                    })),
                    eligiblePlayers: pot.eligiblePlayers.map(p => ({
                        seatNumber: p.seatNumber,
                        userId: p.userId,
                        username: onlineUserManager.getUserInfo(p.userId)?.username || '玩家',
                        holeCards: p.holeCards,
                        handRank: p.handRank,
                        chipsInPlay: p.chipsInPlay
                    }))
                };
                
                allSettlements.push(potSettlement);
                
                // 给获胜者添加筹码
                for (const winner of pot.winners) {
                    await seatManager.updateSeatChips(winner.seatNumber, pot.winningAmount);
                    await this.logAction(winner.userId, winner.seatNumber, this.gamePhase, 'win', pot.winningAmount);
                }
            }
            
            // 广播所有奖池的结算信息
            await this.broadcastSettlement(allSettlements, activePlayers);
        }

        // Move to settle phase
        this.gamePhase = 'settle';
        await this.endGame();
    }
    
    async broadcastSettlement(allSettlements, activePlayers) {
        // 获取所有参与游戏的玩家（包括弃牌的玩家）
        const allPlayersInGame = this.playersInHand;
        
        // 创建获胜者映射
        const winnerMap = new Map();
        for (const pot of allSettlements) {
            for (const winner of pot.winners) {
                winnerMap.set(winner.seatNumber, true);
            }
        }
        
        const settlementInfo = {
            totalPot: this.pot,
            pots: allSettlements,
            communityCards: this.communityCards, // 添加公牌信息
            allPlayers: allPlayersInGame.map(player => {
                const isActive = !player.folded;
                const holeCards = isActive ? this.holeCards.get(player.userId) : null;
                const handRank = isActive ? pokerEngine.getHandRank(holeCards, this.communityCards) : null;
                const seat = seatManager.getSeatByNumber(player.seatNumber);
                const isWinner = winnerMap.has(player.seatNumber);
                
                // 计算获胜金额
                let wonAmount = 0;
                for (const pot of allSettlements) {
                    for (const winner of pot.winners) {
                        if (winner.seatNumber === player.seatNumber) {
                            wonAmount += winner.wonAmount;
                        }
                    }
                }
                
                return {
                    seatNumber: player.seatNumber,
                    userId: player.userId,
                    username: onlineUserManager.getUserInfo(player.userId)?.username || '玩家',
                    holeCards: holeCards,
                    handRank: handRank,
                    chipsInPlay: player.chipsInPlay,
                    currentChips: seat.current_chips, // 当前座位筹码（已更新）
                    folded: player.folded,
                    isWinner: isWinner,
                    wonAmount: wonAmount
                };
            })
        };
        
        // 记录游戏结束日志
        gameLogger.logGameEnd(settlementInfo);
        
        // 广播结算信息
        onlineUserManager.broadcast('game_settlement', { settlementInfo });
    }

    async settlePot(winners, amount) {
        // 获取所有参与游戏的玩家（包括弃牌的玩家）
        const allPlayersInGame = this.playersInHand;
        
        // 获取所有未弃牌的玩家
        const activePlayers = this.playersInHand.filter(p => !p.folded);
        
        // 计算每个未弃牌玩家的牌型
        const playersWithHandRank = activePlayers.map(player => {
            const holeCards = this.holeCards.get(player.userId);
            const handRank = pokerEngine.getHandRank(holeCards, this.communityCards);
            return {
                ...player,
                holeCards,
                handRank
            };
        });
        
        // 创建与broadcastSettlement一致的结构
        const allSettlements = [{
            potSize: this.pot,
            winners: winners.map(w => ({
                seatNumber: w.seatNumber,
                userId: w.userId,
                username: onlineUserManager.getUserInfo(w.userId)?.username || '玩家',
                wonAmount: amount,
                handRank: playersWithHandRank.find(p => p.seatNumber === w.seatNumber)?.handRank
            })),
            eligiblePlayers: playersWithHandRank.map(p => ({
                seatNumber: p.seatNumber,
                userId: p.userId,
                username: onlineUserManager.getUserInfo(p.userId)?.username || '玩家',
                holeCards: p.holeCards,
                handRank: p.handRank,
                chipsInPlay: p.chipsInPlay
            }))
        }];
        
        // 处理获胜者 - 先更新筹码
        for (const winner of winners) {
            // Add chips to winner's seat
            await seatManager.updateSeatChips(winner.seatNumber, amount);
            
            // Log action
            await this.logAction(winner.userId, winner.seatNumber, this.gamePhase, 'win', amount);
        }
        
        // 构建结算信息（与broadcastSettlement一致的结构）
        const settlementInfo = {
            totalPot: this.pot,
            pots: allSettlements,
            communityCards: this.communityCards,
            allPlayers: allPlayersInGame.map(player => {
                const seat = seatManager.getSeatByNumber(player.seatNumber);
                const isWinner = winners.some(w => w.seatNumber === player.seatNumber);
                const isActive = !player.folded;
                const activePlayerData = playersWithHandRank.find(p => p.seatNumber === player.seatNumber);
                
                return {
                    seatNumber: player.seatNumber,
                    userId: player.userId,
                    username: onlineUserManager.getUserInfo(player.userId)?.username || '玩家',
                    holeCards: isActive ? activePlayerData?.holeCards : null,
                    handRank: isActive ? activePlayerData?.handRank : null,
                    chipsInPlay: player.chipsInPlay,
                    currentChips: seat.current_chips,
                    isWinner: isWinner,
                    wonAmount: isWinner ? amount : 0,
                    folded: player.folded
                };
            })
        };
        
        // 广播结算信息
        onlineUserManager.broadcast('game_settlement', { settlementInfo });
        
        // 记录游戏结束日志
        gameLogger.logGameEnd(settlementInfo);
        
        // Move to settle phase and end game
        this.gamePhase = 'settle';
        await this.endGame();
    }

    async endGame() {
        // Update game record if it exists
        if (this.currentGame) {
            await db.query(
                'UPDATE game_records SET end_time = datetime("now"), status = "finished", total_pot = ? WHERE id = ?',
                [this.pot, this.currentGame.id]
            );
        }

        // Reset game state
        this.currentGame = null;
        this.gamePhase = 'waiting';
        this.communityCards = [];
        this.holeCards.clear();
        this.playersInHand = [];
        this.pot = 0;
        this.currentBet = 0;

        // Reset all seats to occupied status and handle players who want to leave
        const occupiedSeats = seatManager.getOccupiedSeats();
        
        // Only move dealer button if there are still players at the table
        if (occupiedSeats.length > 0) {
            // Move dealer button to next occupied seat
            const occupiedSeatNumbers = occupiedSeats.map(seat => seat.seat_number).sort((a, b) => a - b);
            const currentDealerIndex = occupiedSeatNumbers.indexOf(this.dealerSeat);
            if (currentDealerIndex !== -1) {
                // Move to next occupied seat
                this.dealerSeat = occupiedSeatNumbers[(currentDealerIndex + 1) % occupiedSeatNumbers.length];
            } else {
                // If current dealer seat is not occupied, use first occupied seat
                this.dealerSeat = occupiedSeatNumbers[0];
            }
        } else {
            // If no players left, reset dealer seat to null or 0
            this.dealerSeat = 0;
        }
        
        for (const seat of occupiedSeats) {
            // 检查玩家是否想要离开座位
            if (this.playersToLeave.has(seat.user_id)) {
                // 离开座位
                await seatManager.leaveSeat(seat.user_id);
                // 从列表中移除
                this.playersToLeave.delete(seat.user_id);
            } else if (seat.current_chips <= 0) {
                // 筹码为0，强制站起
                gameLogger.logPlayerLeave(seat.user_id, onlineUserManager.getUserInfo(seat.user_id)?.username || '玩家', seat.seat_number);
                await seatManager.leaveSeat(seat.user_id);
            } else {
                // 重置座位状态和准备状态
                await seatManager.updateSeatStatus(seat.seat_number, 'occupied');
                await seatManager.updateSeatReady(seat.seat_number, false);
            }
        }

        // Broadcast user chips update to all users
        const allUsers = await db.query('SELECT id, chips FROM users');
        for (const u of allUsers) {
            const socket = onlineUserManager.getUserSocket(u.id);
            if (socket) {
                socket.send(JSON.stringify({
                    event: 'user_chips_update',
                    data: { chips: u.chips }
                }));
            }
        }

        // Broadcast game end
        this.broadcastGameState();
    }

    async logAction(userId, seatNumber, phase, action, amount) {
        await db.query(
            'INSERT INTO round_actions (game_id, user_id, seat_number, phase, action, amount) VALUES (?, ?, ?, ?, ?, ?)',
            [this.currentGame.id, userId, seatNumber, phase, action, amount]
        );
    }

    async updateGameState() {
        if (this.currentGame) {
            await db.query(
                'UPDATE game_records SET total_pot = ? WHERE id = ?',
                [this.pot, this.currentGame.id]
            );
        }
    }

    getGameState() {
        return {
            currentGame: this.currentGame,
            gamePhase: this.gamePhase,
            communityCards: this.communityCards,
            pot: this.pot,
            currentBet: this.currentBet,
            currentMaxBet: this.currentMaxBet,
            minRaise: this.minRaise,
            dealerSeat: this.dealerSeat,
            currentPlayerIndex: this.currentPlayerIndex,
            playersInHand: this.playersInHand
        };
    }

    // Helper functions
    getPlayerIndexBySeatNumber(seatNumber) {
        return this.playersInHand.findIndex(p => p.seatNumber === seatNumber);
    }

    getNextActivePlayerIndex(startIndex = this.currentPlayerIndex) {
        if (this.playersInHand.length === 0) {
            return null;
        }
        
        if (this.isRoundComplete()) {
            return null;
        }
        
        let index = (startIndex + 1) % this.playersInHand.length;
        let checkedCount = 0;
        
        while (checkedCount < this.playersInHand.length) {
            const player = this.playersInHand[index];
            if (!player.folded && !player.allIn) {
                if (this.currentMaxBet === 0) {
                    return index;
                }
                if (player.currentBet < this.currentMaxBet) {
                    return index;
                }
            }
            index = (index + 1) % this.playersInHand.length;
            checkedCount++;
        }

        return null;
    }

    isRoundComplete() {
        const activePlayers = this.playersInHand.filter(p => !p.folded && !p.allIn);
        if (activePlayers.length === 0) {
            return true;
        }
        
        if (this.currentMaxBet === 0) {
            const allPlayersActed = activePlayers.every(p => p.hasActedThisRound);
            return allPlayersActed;
        }
        
        for (const player of activePlayers) {
            if (player.currentBet < this.currentMaxBet) {
                return false;
            }
        }
        
        return true;
    }

    broadcastGameState() {
        onlineUserManager.broadcast('game_state_update', {
            gameState: this.getGameState()
        });
    }

    broadcastAction(userId, seatNumber, action, amount) {
        const username = onlineUserManager.getUserInfo(userId)?.username || '玩家';
        onlineUserManager.broadcast('action_update', {
            userId,
            seatNumber,
            username,
            action,
            amount
        });
    }
    
    logPlayerAction(userId, username, player, seat, action, amount) {
        gameLogger.logUserAction(
            userId, 
            username, 
            player.seatNumber, 
            action, 
            amount,
            seat.current_chips,
            player.currentBet,
            player.chipsInPlay
        );
    }

    notifyCurrentPlayer() {
        if (this.currentPlayerIndex !== null) {
            const player = this.playersInHand[this.currentPlayerIndex];
            const socket = onlineUserManager.getUserSocket(player.userId);
            if (socket) {
                // 获取玩家的手牌
                const holeCards = this.holeCards.get(player.userId);
                const seat = seatManager.getSeatByNumber(player.seatNumber);
                
                // 计算最小和最大加注金额（总金额，不是增量）
                const minRaiseTotal = this.currentMaxBet + this.minRaise;
                const maxRaiseTotal = player.currentBet + seat.current_chips;
                
                socket.send(JSON.stringify({
                    event: 'your_turn',
                    data: {
                        minCall: this.currentMaxBet - player.currentBet,
                        minRaise: minRaiseTotal,
                        maxRaise: maxRaiseTotal,
                        holeCards: holeCards
                    }
                }));
            }
            
            // 启动倒计时
            this.startActionTimeout(player);
        }
    }
    
    // 启动操作倒计时
    startActionTimeout(player) {
        // 清除之前的定时器
        this.clearActionTimeout();
        
        // 获取超时时间
        const timeout = gameSettings.getActionTimeout();
        this.currentCountdown = timeout;
        
        // 广播初始倒计时
        this.broadcastCountdown(player.seatNumber, this.currentCountdown);
        
        // 启动倒计时广播定时器
        this.countdownInterval = setInterval(() => {
            this.currentCountdown--;
            this.broadcastCountdown(player.seatNumber, this.currentCountdown);
            
            if (this.currentCountdown <= 0) {
                clearInterval(this.countdownInterval);
                this.countdownInterval = null;
            }
        }, 1000);
        
        // 启动超时定时器
        this.actionTimeout = setTimeout(() => {
            this.handleActionTimeout(player);
        }, timeout * 1000);
    }
    
    // 清除操作倒计时
    clearActionTimeout() {
        if (this.actionTimeout) {
            clearTimeout(this.actionTimeout);
            this.actionTimeout = null;
        }
        if (this.countdownInterval) {
            clearInterval(this.countdownInterval);
            this.countdownInterval = null;
        }
        this.currentCountdown = 0;
        
        // 广播清除倒计时
        onlineUserManager.broadcast('countdown_update', { 
            seatNumber: null, 
            countdown: 0 
        });
    }
    
    // 广播倒计时
    broadcastCountdown(seatNumber, countdown) {
        onlineUserManager.broadcast('countdown_update', { 
            seatNumber: seatNumber, 
            countdown: countdown 
        });
    }
    
    // 处理操作超时
    async handleActionTimeout(player) {
        console.log(`Player ${player.userId} action timeout`);
        
        // 计算是否可以过牌
        const callAmount = this.currentMaxBet - player.currentBet;
        const canCheck = callAmount === 0;
        
        if (canCheck) {
            // 自动过牌
            await this.processAction(player.userId, 'check', 0);
        } else {
            // 自动弃牌
            await this.processAction(player.userId, 'fold', 0);
        }
    }
}

module.exports = new GameStateManager();