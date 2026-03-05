const db = require('./db');

class GameSettings {
    constructor() {
        this.settings = new Map();
        this.loadSettings();
    }

    async loadSettings() {
        try {
            const settings = await db.query('SELECT * FROM game_settings');
            for (const setting of settings) {
                this.settings.set(setting.setting_key, setting.setting_value);
            }
        } catch (error) {
            console.error('Error loading game settings:', error);
        }
    }

    async getSetting(key) {
        if (this.settings.size === 0) {
            await this.loadSettings();
        }
        return this.settings.get(key);
    }

    async setSetting(key, value) {
        try {
            await db.run(
                'UPDATE game_settings SET setting_value = ?, updated_at = datetime("now") WHERE setting_key = ?',
                [value, key]
            );
            this.settings.set(key, value);
            return true;
        } catch (error) {
            console.error('Error setting game setting:', error);
            return false;
        }
    }

    async getAllSettings() {
        if (this.settings.size === 0) {
            await this.loadSettings();
        }
        const result = {};
        for (const [key, value] of this.settings) {
            result[key] = value;
        }
        return result;
    }

    getActionTimeout() {
        const timeout = this.settings.get('action_timeout');
        return timeout ? parseInt(timeout) : 30;
    }

    getSmallBlind() {
        const blind = this.settings.get('small_blind');
        return blind ? parseInt(blind) : 10;
    }

    getBigBlind() {
        const blind = this.settings.get('big_blind');
        return blind ? parseInt(blind) : 20;
    }
}

module.exports = new GameSettings();
