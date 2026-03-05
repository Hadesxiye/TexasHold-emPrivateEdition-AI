const fs = require('fs');
const path = require('path');

class GameLogger {
    constructor() {
        this.logFileName = `game_log_${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
        this.logFilePath = path.join(__dirname, 'logs', this.logFileName);
        
        // Create logs directory if it doesn't exist
        if (!fs.existsSync(path.join(__dirname, 'logs'))) {
            fs.mkdirSync(path.join(__dirname, 'logs'));
        }
        
        this.writeLog('游戏日志开始记录');
    }
    
    getTimestamp() {
        return new Date().toISOString();
    }
    
    writeLog(message) {
        const logEntry = `${this.getTimestamp()} - ${message}\n`;
        fs.appendFileSync(this.logFilePath, logEntry, 'utf8');
        console.log(message); // 同时输出到控制台
    }
    
    // 记录游戏阶段变化
    logGamePhaseChange(phase) {
        this.writeLog(`[游戏阶段变化] ${phase}`);
    }
    
    // 记录用户操作
    logUserAction(userId, username, seatNumber, action, amount, chips, currentBet, totalBet) {
        this.writeLog(`[${seatNumber}]座-${username}：${action}${amount > 0 ? amount : ''}-筹码[${chips}] 本轮[${currentBet}] 累计[${totalBet}]`);
    }
    
    // 记录盲注操作
    logBlindAction(userId, username, seatNumber, blindType, amount, chips, currentBet, totalBet) {
        this.writeLog(`[${seatNumber}]座-${username}：${blindType}${amount}-筹码[${chips}] 本轮[${currentBet}] 累计[${totalBet}]`);
    }
    
    // 记录游戏开始
    logGameStart() {
        this.writeLog('=== 游戏开始 ===');
    }
    
    // 记录游戏结束
    logGameEnd(settlementInfo) {
        this.writeLog('=== 游戏结束 ===');
        this.writeLog(`总奖池: ${settlementInfo.totalPot}`);
        
        // 记录每个奖池的结算信息
        if (settlementInfo.pots) {
            for (let i = 0; i < settlementInfo.pots.length; i++) {
                const pot = settlementInfo.pots[i];
                this.writeLog(`\n--- 奖池 ${i + 1}: ${pot.potSize} 筹码 ---`);
                
                // 记录获胜者
                for (const winner of pot.winners) {
                    const handTypeName = this.getHandTypeName(winner.handRank.rank);
                    const handCards = winner.handRank.hand ? 
                        winner.handRank.hand.map(card => `${card.rank}${this.getSuitSymbol(card.suit)}`).join(' ') : '';
                    // 从eligiblePlayers中获取获胜者的手牌
                    const winnerPlayer = pot.eligiblePlayers.find(p => p.seatNumber === winner.seatNumber);
                    const holeCards = winnerPlayer && winnerPlayer.holeCards ? 
                        winnerPlayer.holeCards.map(card => `${card.rank}${this.getSuitSymbol(card.suit)}`).join(', ') : '';
                    this.writeLog(`${winner.username} 胜 手牌：[${holeCards}] 获胜组合：[${handCards}] 牌型：${handTypeName} +${winner.wonAmount}`);
                }
            }
        }
        
        // 记录所有玩家的信息
        this.writeLog('\n--- 所有玩家信息 ---');
        
        // 创建获胜者映射
        const winnerMap = new Map();
        if (settlementInfo.pots) {
            for (const pot of settlementInfo.pots) {
                for (const winner of pot.winners) {
                    if (!winnerMap.has(winner.seatNumber)) {
                        winnerMap.set(winner.seatNumber, 0);
                    }
                    winnerMap.set(winner.seatNumber, winnerMap.get(winner.seatNumber) + winner.wonAmount);
                }
            }
        }
        
        for (const player of settlementInfo.allPlayers) {
            const handTypeName = player.handRank ? this.getHandTypeName(player.handRank.rank) : '未知牌型';
            const handCards = player.handRank && player.handRank.hand ? 
                player.handRank.hand.map(card => `${card.rank}${this.getSuitSymbol(card.suit)}`).join(' ') : '';
            const holeCards = player.holeCards ? 
                player.holeCards.map(card => `${card.rank}${this.getSuitSymbol(card.suit)}`).join(', ') : '';
            
            // 计算筹码变化
            const wonAmount = winnerMap.get(player.seatNumber) || 0;
            const chipsChange = wonAmount - player.chipsInPlay;
            const result = chipsChange >= 0 ? '胜' : '负';
            const changeText = chipsChange >= 0 ? `+${chipsChange}` : `${chipsChange}`;
            
            this.writeLog(`${player.username} ${result} 手牌：[${holeCards}] 获胜组合：[${handCards}] 牌型：${handTypeName} ${changeText}`);
        }
    }
    
    // 记录玩家入座
    logPlayerSit(userId, username, seatNumber, chips) {
        this.writeLog(`[玩家入座] 玩家 ${username} (ID: ${userId}) 坐在了座位 ${seatNumber}，带入筹码: ${chips}`);
    }
    
    // 记录玩家离开
    logPlayerLeave(userId, username, seatNumber) {
        this.writeLog(`[玩家离开] 玩家 ${username} (ID: ${userId}) 离开了座位 ${seatNumber}`);
    }
    
    // 记录玩家准备状态变化
    logPlayerReady(userId, username, seatNumber, isReady) {
        this.writeLog(`[准备状态] 玩家 ${username} (ID: ${userId}, 座位: ${seatNumber}) 准备状态变为: ${isReady ? '准备' : '未准备'}`);
    }
    
    // 辅助方法：获取花色符号
    getSuitSymbol(suit) {
        switch (suit) {
            case 'hearts': return '♥';
            case 'diamonds': return '♦';
            case 'clubs': return '♣';
            case 'spades': return '♠';
            default: return '?';
        }
    }
    
    // 辅助方法：获取牌型名称
    getHandTypeName(handType) {
        const handTypes = [
            '', '高牌', '一对', '两对', '三条', '顺子', '同花', 
            '葫芦', '四条', '同花顺', '皇家同花顺'
        ];
        return handTypes[handType] || '未知牌型';
    }
}

module.exports = new GameLogger();