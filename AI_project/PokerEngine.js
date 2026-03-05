class PokerEngine {
    constructor() {
        this.ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
        this.suits = ['hearts', 'diamonds', 'clubs', 'spades'];
    }

    // Create a new deck of 52 cards
    createDeck() {
        const deck = [];
        for (const suit of this.suits) {
            for (const rank of this.ranks) {
                deck.push({ rank, suit });
            }
        }
        return deck;
    }

    // Shuffle a deck using Fisher-Yates algorithm
    shuffleDeck(deck) {
        const shuffled = [...deck];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled;
    }

    // Deal cards to players and community
    dealCards(numPlayers) {
        const deck = this.shuffleDeck(this.createDeck());
        const hands = [];
        const communityCards = [];

        // Deal two cards to each player
        for (let i = 0; i < numPlayers; i++) {
            hands.push([deck.pop(), deck.pop()]);
        }

        // Deal community cards (flop, turn, river)
        deck.pop(); // Burn card
        communityCards.push(deck.pop(), deck.pop(), deck.pop()); // Flop
        deck.pop(); // Burn card
        communityCards.push(deck.pop()); // Turn
        deck.pop(); // Burn card
        communityCards.push(deck.pop()); // River

        return { hands, communityCards };
    }

    // Get hand rank from 7 cards (2 hole cards + 5 community cards)
    getHandRank(holeCards, communityCards) {
        const allCards = [...holeCards, ...communityCards];
        const combinations = this.getCombinations(allCards, 5);
        let bestRank = 0;
        let bestHand = null;

        for (const combo of combinations) {
            const rank = this.evaluateHand(combo);
            if (rank > bestRank) {
                bestRank = rank;
                bestHand = combo;
            }
        }

        return { rank: bestRank, hand: bestHand };
    }

    // Evaluate a 5-card hand and return its rank
    evaluateHand(cards) {
        const ranks = this.getRanksCount(cards);
        const suits = this.getSuitsCount(cards);
        const isFlush = Object.values(suits).some(count => count === 5);
        const isStraight = this.isStraight(cards);
        const rankCounts = Object.values(ranks).sort((a, b) => b - a);

        // Royal Flush
        if (isFlush && isStraight && this.hasAceHigh(cards)) {
            return 10;
        }
        // Straight Flush
        if (isFlush && isStraight) {
            return 9;
        }
        // Four of a Kind
        if (rankCounts[0] === 4) {
            return 8;
        }
        // Full House
        if (rankCounts[0] === 3 && rankCounts[1] === 2) {
            return 7;
        }
        // Flush
        if (isFlush) {
            return 6;
        }
        // Straight
        if (isStraight) {
            return 5;
        }
        // Three of a Kind
        if (rankCounts[0] === 3) {
            return 4;
        }
        // Two Pair
        if (rankCounts[0] === 2 && rankCounts[1] === 2) {
            return 3;
        }
        // One Pair
        if (rankCounts[0] === 2) {
            return 2;
        }
        // High Card
        return 1;
    }

    // Helper functions
    getRanksCount(cards) {
        const counts = {};
        for (const card of cards) {
            counts[card.rank] = (counts[card.rank] || 0) + 1;
        }
        return counts;
    }

    getSuitsCount(cards) {
        const counts = {};
        for (const card of cards) {
            counts[card.suit] = (counts[card.suit] || 0) + 1;
        }
        return counts;
    }

    isStraight(cards) {
        const rankValues = cards.map(card => this.ranks.indexOf(card.rank)).sort((a, b) => a - b);
        const uniqueValues = [...new Set(rankValues)];

        // Check for regular straight
        if (uniqueValues.length === 5) {
            if (uniqueValues[4] - uniqueValues[0] === 4) {
                return true;
            }
            // Check for Ace-low straight (A-2-3-4-5)
            if (uniqueValues.includes(0) && uniqueValues.includes(1) && uniqueValues.includes(2) && uniqueValues.includes(3) && uniqueValues.includes(12)) {
                return true;
            }
        }
        return false;
    }

    hasAceHigh(cards) {
        const rankValues = cards.map(card => this.ranks.indexOf(card.rank));
        return rankValues.includes(12) && rankValues.includes(11) && rankValues.includes(10);
    }

    getCombinations(array, length) {
        if (length === 1) return array.map(item => [item]);
        const combinations = [];
        for (let i = 0; i <= array.length - length; i++) {
            const head = array[i];
            const tailCombinations = this.getCombinations(array.slice(i + 1), length - 1);
            for (const tail of tailCombinations) {
                combinations.push([head, ...tail]);
            }
        }
        return combinations;
    }

    // Compare two hands and return the winner (1 for hand1, -1 for hand2, 0 for tie)
    compareHands(hand1, hand2) {
        if (hand1.rank > hand2.rank) return 1;
        if (hand1.rank < hand2.rank) return -1;
        
        // Same rank, compare high cards
        const hand1Values = hand1.hand.map(card => this.ranks.indexOf(card.rank)).sort((a, b) => b - a);
        const hand2Values = hand2.hand.map(card => this.ranks.indexOf(card.rank)).sort((a, b) => b - a);

        for (let i = 0; i < hand1Values.length; i++) {
            if (hand1Values[i] > hand2Values[i]) return 1;
            if (hand1Values[i] < hand2Values[i]) return -1;
        }

        return 0;
    }

    // Calculate pots and winners
    calculatePots(players) {
        const activePlayers = players.filter(p => !p.folded && p.chipsInPlay > 0);
        if (activePlayers.length === 0) return [];

        // 为每个玩家计算牌型
        for (const player of activePlayers) {
            const hand = this.getHandRank(player.holeCards, player.communityCards);
            player.handRank = hand;
        }

        // 按照下注金额排序
        const sortedPlayers = [...activePlayers].sort((a, b) => a.chipsInPlay - b.chipsInPlay);
        const pots = [];
        let processedAmount = 0;

        // 创建奖池
        for (let i = 0; i < sortedPlayers.length; i++) {
            const currentPlayer = sortedPlayers[i];
            const currentAmount = currentPlayer.chipsInPlay;
            
            if (currentAmount > processedAmount) {
                const potSize = (currentAmount - processedAmount) * (sortedPlayers.length - i);
                
                // 确定哪些玩家可以竞争这个奖池
                const eligiblePlayers = sortedPlayers.slice(i);
                
                // 找到最佳手牌
                let bestHand = null;
                let winners = [];
                
                for (const player of eligiblePlayers) {
                    if (!bestHand || this.compareHands(player.handRank, bestHand) > 0) {
                        bestHand = player.handRank;
                        winners = [player];
                    } else if (this.compareHands(player.handRank, bestHand) === 0) {
                        winners.push(player);
                    }
                }
                
                pots.push({
                    size: potSize,
                    winners: winners,
                    winningAmount: Math.floor(potSize / winners.length),
                    eligiblePlayers: eligiblePlayers
                });
                
                processedAmount = currentAmount;
            }
        }

        return pots;
    }
}

module.exports = new PokerEngine();