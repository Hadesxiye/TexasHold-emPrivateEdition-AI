const bcrypt = require('bcrypt');

const password = 'hades';
const saltRounds = 10;

bcrypt.hash(password, saltRounds, (err, hash) => {
    if (err) {
        console.error('Error generating hash:', err);
        process.exit(1);
    }
    console.log('Generated hash for password "hades":');
    console.log(hash);
    process.exit(0);
});