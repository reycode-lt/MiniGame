const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const config = require("./config");
const PORT = process.env.PORT || process.env.SERVER_PORT || config.port || 3000;

app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
});
app.use(express.json({ limit: "8mb" }));

const dbDir = path.join(__dirname, "database");
const dbFile = path.join(dbDir, "users.json");
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
if (!fs.existsSync(dbFile)) fs.writeFileSync(dbFile, JSON.stringify({ users: [], scores: [] }, null, 2));

function readDb() {
    try {
        return JSON.parse(fs.readFileSync(dbFile, "utf8"));
    } catch {
        return { users: [], scores: [] };
    }
}

function writeDb(db) {
    const tmp = dbFile + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, dbFile);
}

function findUser(username) {
    return readDb().users.find((u) => u.username === username) || null;
}

function saveUser(user) {
    const db = readDb();
    const index = db.users.findIndex((u) => u.username === user.username);
    if (index >= 0) db.users[index] = user;
    else db.users.push(user);
    writeDb(db);
    return user;
}

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/game", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "game.html"));
});

app.get("/game/ular", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "game", "ular.html"));
});

app.get("/dashboard", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "dashboard.html"));
});

app.get("/rank", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "rank.html"));
});

app.get("/profile", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "profile.html"));
});

app.get(["/gaplek", "/join/gaplek/:code"], (req, res) => {
    res.sendFile(path.join(__dirname, "public", "game", "gaplek.html"));
});

app.get(["/game/pool", "/8ballpool", "/join/8ballpool/:code"], (req, res) => {
    res.sendFile(path.join(__dirname, "public", "game", "pool.html"));
});

app.use(express.static(path.join(__dirname, "public")));













const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    return ["scrypt", 16384, 8, 1, salt.toString("base64"), derived.toString("base64")].join("$");
}

function legacyHashPassword(password) {
    return crypto.createHash("sha256").update("reycode-minigame:" + password).digest("hex");
}

function safeEqualText(a, b) {
    const left = Buffer.from(String(a || ""));
    const right = Buffer.from(String(b || ""));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function verifyPassword(password, stored) {
    const value = String(stored || "");
    if (value.startsWith("scrypt$")) {
        const parts = value.split("$");
        if (parts.length !== 6) return { ok: false, legacy: false };
        const N = Number(parts[1]);
        const r = Number(parts[2]);
        const pp = Number(parts[3]);
        if (!Number.isInteger(N) || N < 1024 || N > 131072 || (N & (N - 1)) !== 0) return { ok: false, legacy: false };
        if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(pp) || pp < 1 || pp > 16) return { ok: false, legacy: false };
        try {
            const salt = Buffer.from(parts[4], "base64");
            const expected = Buffer.from(parts[5], "base64");
            if (!salt.length || expected.length < 32 || expected.length > 128) return { ok: false, legacy: false };
            const derived = crypto.scryptSync(password, salt, expected.length, { N, r, p: pp, maxmem: 256 * 1024 * 1024 });
            return { ok: crypto.timingSafeEqual(derived, expected), legacy: false };
        } catch {
            return { ok: false, legacy: false };
        }
    }
    if (/^[a-f0-9]{64}$/.test(value)) {
        return { ok: safeEqualText(legacyHashPassword(password), value), legacy: true };
    }
    return { ok: false, legacy: false };
}

const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(18).toString("hex"));

function hashToken(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function issueToken(user) {
    const token = crypto.randomBytes(32).toString("hex");
    user.tokenHash = hashToken(token);
    user.tokenExpiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
    delete user.token;
    return token;
}

function userByToken(db, token) {
    const value = String(token || "").trim();
    if (!value || value.length > 256) return null;
    const hashed = hashToken(value);
    let user = db.users.find((u) => u.tokenHash && safeEqualText(u.tokenHash, hashed));
    if (user) {
        if (!user.tokenExpiresAt || Date.parse(user.tokenExpiresAt) <= Date.now()) {
            delete user.tokenHash;
            delete user.tokenExpiresAt;
            delete user.token;
            writeDb(db);
            return null;
        }
        return user;
    }
    user = db.users.find((u) => u.token && safeEqualText(u.token, value));
    if (!user) return null;
    user.tokenHash = hashed;
    user.tokenExpiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
    delete user.token;
    writeDb(db);
    return user;
}

const authAttempts = new Map();

function clientIp(req) {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(forwarded)) return forwarded;
    return String(req.socket?.remoteAddress || "unknown").slice(0, 45);
}

function pruneAttempts(key, windowMs, now) {
    const list = (authAttempts.get(key) || []).filter((at) => now - at < windowMs);
    if (list.length) authAttempts.set(key, list);
    else authAttempts.delete(key);
    return list;
}

function rateLimitRetryAfter(buckets) {
    const now = Date.now();
    let retryAfter = 0;
    for (const bucket of buckets) {
        const list = pruneAttempts(bucket.key, bucket.windowMs, now);
        if (list.length >= bucket.limit) {
            retryAfter = Math.max(retryAfter, Math.ceil((bucket.windowMs - (now - list[0])) / 1000));
        }
    }
    return retryAfter;
}

function recordAttempts(buckets) {
    const now = Date.now();
    for (const bucket of buckets) {
        const list = pruneAttempts(bucket.key, bucket.windowMs, now);
        list.push(now);
        authAttempts.set(bucket.key, list);
    }
}

function clearAttempts(buckets) {
    for (const bucket of buckets) {
        if (bucket.clearable !== false) authAttempts.delete(bucket.key);
    }
}

function loginBuckets(ip, username) {
    const name = username.toLowerCase();
    return [
        { key: "login-ip-user:" + ip + ":" + name, limit: 8, windowMs: 15 * 60 * 1000 },
        { key: "login-user:" + name, limit: 20, windowMs: 15 * 60 * 1000 }
    ];
}

function registerBuckets(ip, username) {
    const name = username.toLowerCase();
    return [
        { key: "register-ip-user:" + ip + ":" + name, limit: 10, windowMs: 15 * 60 * 1000 },
        { key: "register-user:" + name, limit: 10, windowMs: 15 * 60 * 1000 },
        { key: "register-ip:" + ip, limit: 30, windowMs: 60 * 60 * 1000, clearable: false }
    ];
}

function authLog(event, username, ip) {
    const name = String(username || "").replace(/[^\w .@-]/g, "").slice(0, 24);
    console.log("[auth] " + event + " username=" + name + " ip=" + ip + " at=" + new Date().toISOString());
}

function tooManyAttempts(res, retryAfter) {
    res.setHeader("Retry-After", String(retryAfter));
    return res.status(429).json({ ok: false, error: "Terlalu banyak percobaan. Coba lagi dalam " + Math.max(1, Math.ceil(retryAfter / 60)) + " menit ya.", retryAfter });
}


const START_COINS = 500;
const DAILY_COINS = 100;
const DAILY_THRESHOLD = 100;
const BET_OPTIONS = [0, 10, 25, 50, 100];
const AI_BET_OPTIONS = [0, 10, 25];
const WIN_REWARD = { pool: 30, gaplek: 40 };
const DAILY_REWARD_CAP = 300;

function wibDateKey(now = new Date()) {
    return new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
}

function nextWibMidnight(now = new Date()) {
    const wib = new Date(now.getTime() + 7 * 3600000);
    wib.setUTCHours(24, 0, 0, 0);
    return new Date(wib.getTime() - 7 * 3600000).toISOString();
}

function ensureCoins(user) {
    let changed = false;
    if (typeof user.coins !== "number" || !Number.isFinite(user.coins)) {
        user.coins = START_COINS;
        changed = true;
    }
    user.coins = Math.max(0, Math.floor(user.coins));
    if (!user.coinDay || user.coinDay.date !== wibDateKey()) {
        user.coinDay = { date: wibDateKey(), earned: 0, aiNet: 0, lastAward: {} };
        changed = true;
    }
    return changed;
}

function dailyInfo(user) {
    ensureCoins(user);
    return {
        amount: DAILY_COINS,
        threshold: DAILY_THRESHOLD,
        available: user.coins < DAILY_THRESHOLD && user.lastDailyClaim !== wibDateKey(),
        nextAt: nextWibMidnight()
    };
}

function awardReward(user, amount, game, cooldownSec) {
    ensureCoins(user);
    const now = Date.now();
    const last = user.coinDay.lastAward[game] || 0;
    if (cooldownSec && now - last < cooldownSec * 1000) return 0;
    const room = Math.max(0, DAILY_REWARD_CAP - user.coinDay.earned);
    const given = Math.max(0, Math.min(Math.floor(amount), room));
    if (given > 0) {
        user.coins += given;
        user.coinDay.earned += given;
        user.coinDay.lastAward[game] = now;
    }
    return given;
}

function authUser(req, db) {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
    return userByToken(db, token);
}

function publicUser(user) {
    if (user && user.username) ensureCoins(user);
    user = user || {};
    return {
        username: user.username,
        bestScore: user.bestScore,
        totalScore: user.totalScore,
        gamesPlayed: user.gamesPlayed,
        wins: user.wins,
        lastPlayedAt: user.lastPlayedAt,
        coins: user.coins || 0,
        dailyClaim: user.username ? dailyInfo(user) : null,
        profilePhoto: user.profilePhoto || "",
        background: user.background || ""
    };
}

app.post("/api/register", (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const password = String(req.body.password || "");
    const ip = clientIp(req);
    const buckets = registerBuckets(ip, username);
    const retryAfter = rateLimitRetryAfter(buckets);
    if (retryAfter) {
        authLog("register_rate_limited", username, ip);
        return tooManyAttempts(res, retryAfter);
    }
    recordAttempts(buckets);
    if (!username || password.length < 6 || password.length > 128) {
        authLog("register_failed", username, ip);
        return res.status(400).json({ ok: false, error: "Username wajib diisi dan password minimal 6 karakter." });
    }
    if (findUser(username)) {
        authLog("register_failed", username, ip);
        return res.status(409).json({ ok: false, error: "Username sudah dipakai." });
    }
    const user = {
        username,
        passwordHash: hashPassword(password),
        bestScore: 0,
        totalScore: 0,
        gamesPlayed: 0,
        wins: 0,
        coins: START_COINS,
        lastDailyClaim: "",
        lastPlayedAt: new Date().toISOString(),
        createdAt: new Date().toISOString()
    };
    const token = issueToken(user);
    saveUser(user);
    clearAttempts(buckets);
    authLog("register_success", username, ip);
    res.json({ ok: true, token, tokenExpiresAt: user.tokenExpiresAt, user: publicUser(user) });
});

app.post("/api/login", (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const password = String(req.body.password || "");
    const ip = clientIp(req);
    const buckets = loginBuckets(ip, username);
    const retryAfter = rateLimitRetryAfter(buckets);
    if (retryAfter) {
        authLog("login_rate_limited", username, ip);
        return tooManyAttempts(res, retryAfter);
    }
    const user = username && password.length <= 256 ? findUser(username) : null;
    const checked = verifyPassword(password, user?.passwordHash || DUMMY_PASSWORD_HASH);
    if (!user || !user.passwordHash || !checked.ok) {
        recordAttempts(buckets);
        authLog("login_failed", username, ip);
        return res.status(401).json({ ok: false, error: "Username atau password salah." });
    }
    clearAttempts(buckets);
    if (checked.legacy) user.passwordHash = hashPassword(password);
    const token = issueToken(user);
    ensureCoins(user);
    saveUser(user);
    authLog("login_success", username, ip);
    res.json({ ok: true, token, tokenExpiresAt: user.tokenExpiresAt, user: publicUser(user) });
});

app.post("/api/logout", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (user) {
        delete user.tokenHash;
        delete user.tokenExpiresAt;
        delete user.token;
        writeDb(db);
        authLog("logout", user.username, clientIp(req));
    }
    res.json({ ok: true });
});

app.get("/api/me", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false });
    if (ensureCoins(user)) writeDb(db);
    const rank = db.users.filter((u) => u.bestScore > user.bestScore).length + 1;
    res.json({ ok: true, user: publicUser(user), rank });
});

app.get("/api/users", (req, res) => {
    res.json({ ok: true, db: true, count: onlineCount() });
});

app.get("/api/pringkat", (req, res) => {
    const peringkat = readDb().users
        .map(publicUser)
        .sort((a, b) => b.bestScore - a.bestScore || b.totalScore - a.totalScore)
        .slice(0, 50);
    res.json({ ok: true, db: true, peringkat });
});

app.post("/api/score", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false, error: "Login dulu ya." });
    const score = Math.min(1000, Math.max(0, Math.floor(Number(req.body.score) || 0)));
    db.scores.push({ username: user.username, score, game: String(req.body.game || "ular").slice(0, 24), createdAt: new Date().toISOString() });
    ensureCoins(user);
    user.totalScore = (user.totalScore || 0) + score;
    user.gamesPlayed = (user.gamesPlayed || 0) + 1;
    user.bestScore = Math.max(user.bestScore || 0, score);
    user.lastPlayedAt = new Date().toISOString();
    let coinsEarned = 0;
    if (score > 0) {
        coinsEarned = awardReward(user, Math.min(50, Math.floor(score / 10)), "ular", 60);
    }
    writeDb(db);
    res.json({ ok: true, db: true, coinsEarned, user: publicUser(user) });
});

app.post("/api/coins/daily", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false, error: "Login dulu ya." });
    ensureCoins(user);
    if (user.coins >= DAILY_THRESHOLD) {
        writeDb(db);
        return res.status(400).json({ ok: false, error: "Koin kamu masih di atas " + DAILY_THRESHOLD + ", klaim harian muncul kalau koinmu di bawah itu." });
    }
    if (user.lastDailyClaim === wibDateKey()) {
        writeDb(db);
        return res.status(400).json({ ok: false, error: "Sudah klaim hari ini. Klaim lagi besok ya (WIB)." });
    }
    user.coins += DAILY_COINS;
    user.lastDailyClaim = wibDateKey();
    writeDb(db);
    res.json({ ok: true, amount: DAILY_COINS, user: publicUser(user) });
});

const aiMatches = new Map();

app.post("/api/coins/ai/start", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false, error: "Login dulu ya." });
    const game = req.body.game === "gaplek" ? "gaplek" : "pool";
    const bet = Math.floor(Number(req.body.bet) || 0);
    if (!AI_BET_OPTIONS.includes(bet)) return res.status(400).json({ ok: false, error: "Taruhan Vs AI maksimal 25 koin." });
    ensureCoins(user);
    if (bet > user.coins) return res.status(400).json({ ok: false, error: "Koin kamu tidak cukup buat taruhan itu." });
    user.coins -= bet;
    writeDb(db);
    const matchId = crypto.randomBytes(12).toString("hex");
    aiMatches.set(matchId, { username: user.username, game, bet, at: Date.now(), passPotSelf: 0, passPotBot: 0, passCount: 0, lastPassAt: 0 });
    res.json({ ok: true, matchId, bet, user: publicUser(user) });
});

const PASS_FEE = 25;

app.post("/api/coins/ai/pass", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false, error: "Login dulu ya." });
    const match = aiMatches.get(String(req.body.matchId || ""));
    if (!match || match.username !== user.username) return res.status(400).json({ ok: false, error: "Match tidak ditemukan." });
    if (match.game !== "gaplek") return res.status(400).json({ ok: false, error: "Bayar lewat cuma buat Gaplek." });
    const now = Date.now();
    if (now - match.lastPassAt < 1500 || match.passCount >= 30) {
        return res.json({ ok: true, paid: 0, skipped: true, pot: match.bet + match.passPotSelf + match.passPotBot, user: publicUser(user) });
    }
    match.lastPassAt = now;
    match.passCount += 1;
    ensureCoins(user);
    let paid = 0;
    if (req.body.bot) {
        paid = PASS_FEE;
        match.passPotBot += paid;
    } else {
        paid = Math.min(PASS_FEE, user.coins);
        user.coins -= paid;
        match.passPotSelf += paid;
        writeDb(db);
    }
    res.json({ ok: true, paid, pot: match.bet + match.passPotSelf + match.passPotBot, user: publicUser(user) });
});

app.post("/api/coins/ai/result", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false, error: "Login dulu ya." });
    const match = aiMatches.get(String(req.body.matchId || ""));
    if (!match || match.username !== user.username) return res.status(400).json({ ok: false, error: "Match tidak ditemukan." });
    aiMatches.delete(String(req.body.matchId || ""));
    ensureCoins(user);
    const result = ["win", "lose", "draw"].includes(req.body.result) ? req.body.result : "lose";
    const tooFast = Date.now() - match.at < 20000;
    let payout = 0;
    let earned = 0;
    const passSelf = match.passPotSelf || 0;
    const passBot = match.passPotBot || 0;
    if (result === "draw" || tooFast) {
        payout = match.bet + passSelf;
        user.coins += payout;
    } else if (result === "win") {
        if (match.bet > 0) {
            const profitRoom = Math.max(0, 200 - user.coinDay.aiNet);
            const profit = Math.min(match.bet, profitRoom);
            const botPaid = Math.min(passBot, Math.max(0, profitRoom - profit));
            payout = match.bet + profit + passSelf + botPaid;
            user.coinDay.aiNet += profit + botPaid;
            user.coins += payout;
            earned = profit + botPaid;
        } else {
            const botPaid = Math.min(passBot, Math.max(0, 200 - user.coinDay.aiNet));
            user.coinDay.aiNet += botPaid;
            earned = awardReward(user, WIN_REWARD[match.game], match.game + "-ai", 60) + botPaid;
            payout = earned + passSelf;
            user.coins += passSelf + botPaid;
        }
        user.wins = (user.wins || 0) + 1;
    } else if (match.bet === 0) {
        earned = awardReward(user, 5, match.game + "-ai-lose", 60);
        payout = earned;
    }
    user.gamesPlayed = (user.gamesPlayed || 0) + 1;
    user.lastPlayedAt = new Date().toISOString();
    writeDb(db);
    res.json({ ok: true, payout, earned, bet: match.bet, user: publicUser(user) });
});

const onlineUsers = new Map();

function onlineCount() {
    return new Set(onlineUsers.values()).size;
}

function broadcastOnline() {
    io.emit("onlineUsers", { count: onlineCount() });
}

const ARENA = 600;
const CELL = 20;
const players = new Map();
let food = randomFood();

function randomFood() {
    return {
        x: Math.floor(Math.random() * (ARENA / CELL)) * CELL,
        y: Math.floor(Math.random() * (ARENA / CELL)) * CELL
    };
}

function spawnPlayer(id, username) {
    const colors = ["#22c55e", "#3b82f6", "#ef4444", "#f59e0b", "#a855f7", "#06b6d4", "#ec4899"];
    const x = Math.floor(Math.random() * 20 + 5) * CELL;
    const y = Math.floor(Math.random() * 20 + 5) * CELL;
    return {
        id,
        username: username || "Pemain",
        color: colors[players.size % colors.length],
        score: 0,
        dir: { x: 1, y: 0 },
        nextDir: { x: 1, y: 0 },
        body: [
            { x, y },
            { x: x - CELL, y },
            { x: x - CELL * 2, y }
        ]
    };
}


const poolQueue = [];
const poolRooms = new Map();

function poolRoomCode() {
    return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function parseEntry(data) {
    const obj = typeof data === "object" && data ? data : { username: data };
    return {
        username: String(obj.username || "Pemain").trim().slice(0, 24) || "Pemain",
        token: String(obj.token || ""),
        bet: BET_OPTIONS.includes(Math.floor(Number(obj.bet) || 0)) ? Math.floor(Number(obj.bet) || 0) : -1
    };
}

function entryError(entry) {
    if (entry.bet < 0) return "Pilihan taruhan tidak valid.";
    const db = readDb();
    const user = userByToken(db, entry.token);
    if (!user) return "Login dulu ya.";
    entry.username = user.username;
    ensureCoins(user);
    if (entry.bet > 0 && user.coins < entry.bet) return "Koin kamu tidak cukup buat taruhan " + entry.bet + ". Saldo kamu " + user.coins + " koin.";
    return "";
}

function startMatch(room, game) {
    if (room.started) return true;
    const bet = room.bet || 0;
    const db = readDb();
    const debited = [];
    for (const player of room.players) {
        const user = db.users.find((u) => u.username === player.username);
        if (!user) continue;
        ensureCoins(user);
        player.coins = user.coins;
        if (bet > 0) {
            const tokenUser = userByToken(db, player.token);
            if (!tokenUser || tokenUser.username !== player.username || user.coins < bet) {
                debited.forEach((u) => { u.coins += bet; });
                writeDb(db);
                room.players.forEach((pl) => io.to(pl.id).emit((game === "gaplek" ? "gaple" : game) + "Error", "Ada pemain yang koinnya tidak cukup buat taruhan " + bet + ". Taruhan dibatalkan, koin kembali."));
                return false;
            }
            user.coins -= bet;
            player.coins = user.coins;
            debited.push(user);
        }
    }
    room.pot = bet * room.players.length;
    room.passPot = 0;
    room.passPaidBy = {};
    room.passIds = new Set();
    room.standing = new Set();
    room.left = new Set();
    room.nextBet = null;
    room.betProposal = null;
    room.started = true;
    room.settled = false;
    room.reports = {};
    writeDb(db);
    return true;
}

function settleMatch(room, game, winnerName) {
    if (!room.started || room.settled) return;
    room.settled = true;
    if (room.reportTimer) clearTimeout(room.reportTimer);
    const db = readDb();
    const bet = room.bet || 0;
    const totalPot = (room.pot || 0) + (room.passPot || 0);
    room.players.forEach((player) => {
        const user = db.users.find((u) => u.username === player.username);
        if (!user) return;
        ensureCoins(user);
        let earned = 0;
        const hasLeft = room.left && room.left.has(player.username);
        if (hasLeft && player.username !== winnerName) {
            earned = 0;
        } else if (!winnerName) {
            const refund = bet + ((room.passPaidBy || {})[player.username] || 0);
            if (refund > 0) { user.coins += refund; earned = refund; }
        } else if (player.username === winnerName) {
            if (totalPot > 0) { user.coins += totalPot; earned = totalPot; }
            else earned = awardReward(user, WIN_REWARD[game], game + "-online", 60);
            user.wins = (user.wins || 0) + 1;
        } else if (bet === 0) {
            earned = awardReward(user, 5, game + "-online-lose", 60);
        }
        user.gamesPlayed = (user.gamesPlayed || 0) + 1;
        user.lastPlayedAt = new Date().toISOString();
        player.coins = user.coins;
        player.earned = earned;
    });
    writeDb(db);
    room.players.forEach((player) => {
        io.to(player.id).emit("coinResult", {
            game, winner: winnerName || "", bet, pot: (room.pot || 0) + (room.passPot || 0), passPot: room.passPot || 0,
            earned: player.earned || 0, coins: player.coins
        });
    });
}

function reportResult(socket, room, game, winnerName) {
    if (!room || !room.started || room.settled) return;
    const me = room.players.find((pl) => pl.id === socket.id);
    if (!me) return;
    const winner = String(winnerName || "").trim().slice(0, 24);
    if (winner && !room.players.some((pl) => pl.username === winner)) return;
    room.reports[me.username] = winner;
    const reports = Object.values(room.reports);
    const activeCount = room.players.filter((pl) => !(room.left && room.left.has(pl.username))).length;
    const agreed = reports.find((w) => reports.filter((x) => x === w).length >= 2);
    if (agreed !== undefined || reports.length >= Math.max(1, activeCount)) {
        settleMatch(room, game, agreed !== undefined ? agreed : reports[0]);
        return;
    }
    if (!room.reportTimer) {
        room.reportTimer = setTimeout(() => {
            const first = Object.values(room.reports || {})[0];
            settleMatch(room, game, first || "");
        }, 45000);
    }
}

function poolStart(room) {
    if (!startMatch(room, "pool")) return false;
    room.players.forEach((player, index) => {
        io.to(player.id).emit("poolStart", {
            room: room.code,
            you: index,
            players: room.players.map((p) => p.username),
            bet: room.bet || 0,
            pot: room.pot || 0,
            coins: player.coins
        });
    });
    return true;
}


const gapleQueue = [];
const gapleRooms = new Map();

function gapleStart(room) {
    if (!startMatch(room, "gaplek")) return false;
    room.players.forEach((player, index) => {
        io.to(player.id).emit("gapleStart", {
            room: room.code,
            you: index,
            players: room.players.map((p) => p.username),
            bet: room.bet || 0,
            pot: room.pot || 0,
            coins: player.coins
        });
    });
    return true;
}

function roomOf(socket, game) {
    return game === "pool" ? poolRooms.get(socket.data.poolRoom) : gapleRooms.get(socket.data.gapleRoom);
}

function broadcastRoom(room, event, data) {
    room.players.forEach((player) => io.to(player.id).emit(event, data));
}

function handleStand(socket, game, standing) {
    const room = roomOf(socket, game);
    if (!room || !room.started || room.settled) return;
    const me = room.players.find((pl) => pl.id === socket.id);
    if (!me || (room.left && room.left.has(me.username))) return;
    if (!room.standing) room.standing = new Set();
    if (standing) room.standing.add(me.username);
    else room.standing.delete(me.username);
    broadcastRoom(room, "standUpdate", { game, username: me.username, standing: !!standing, standingList: [...room.standing], leftList: [...(room.left || [])] });
}

function handleLeave(socket, game) {
    const room = roomOf(socket, game);
    if (!room) return;
    const me = room.players.find((pl) => pl.id === socket.id);
    if (!me) return;
    if (!room.started) {
        room.players = room.players.filter((pl) => pl.id !== socket.id);
        broadcastRoom(room, game === "pool" ? "poolLeft" : "gapleLeft", { username: me.username });
        if (!room.players.length) (game === "pool" ? poolRooms : gapleRooms).delete(room.code);
        return;
    }
    if (room.settled) return;
    if (!room.left) room.left = new Set();
    if (room.left.has(me.username)) return;
    room.left.add(me.username);
    if (room.standing) room.standing.delete(me.username);
    const remaining = room.players.filter((pl) => !room.left.has(pl.username));
    broadcastRoom(room, "playerLeft", { game, username: me.username, leftList: [...room.left], standingList: [...(room.standing || [])] });
    if (remaining.length <= 1) {
        settleMatch(room, game, remaining.length === 1 ? remaining[0].username : "");
        (game === "pool" ? poolRooms : gapleRooms).delete(room.code);
    }
}

function handleBetProposal(socket, game, data) {
    const room = roomOf(socket, game);
    if (!room || !room.started || room.settled) return;
    const me = room.players.find((pl) => pl.id === socket.id);
    if (!me || (room.left && room.left.has(me.username))) return;
    const bet = Math.floor(Number(data?.bet) || 0);
    if (!BET_OPTIONS.includes(bet)) return socket.emit(game === "pool" ? "poolError" : "gapleError", "Pilihan taruhan tidak valid.");
    room.betProposal = { from: me.username, bet, approvals: new Set([me.username]) };
    broadcastRoom(room, "betProposal", { game, from: me.username, bet });
    checkBetProposal(room, game);
}

function checkBetProposal(room, game) {
    const proposal = room.betProposal;
    if (!proposal) return;
    const active = room.players.filter((pl) => !(room.left && room.left.has(pl.username)));
    if (active.every((pl) => proposal.approvals.has(pl.username))) {
        room.nextBet = proposal.bet;
        room.betProposal = null;
        broadcastRoom(room, "betAgreed", { game, bet: room.nextBet });
    }
}

function handleBetResponse(socket, game, data) {
    const room = roomOf(socket, game);
    if (!room || !room.betProposal) return;
    const me = room.players.find((pl) => pl.id === socket.id);
    if (!me) return;
    if (!data?.accept) {
        const proposal = room.betProposal;
        room.betProposal = null;
        broadcastRoom(room, "betRejected", { game, from: proposal.from, bet: proposal.bet, by: me.username });
        return;
    }
    room.betProposal.approvals.add(me.username);
    checkBetProposal(room, game);
}

function handleGaplePass(socket, data) {
    const room = gapleRooms.get(socket.data.gapleRoom);
    if (!room || !room.started || room.settled) return;
    const me = room.players.find((pl) => pl.id === socket.id);
    if (!me || (room.left && room.left.has(me.username))) return;
    if (room.standing && room.standing.has(me.username)) return;
    const passId = String(data?.passId || "").slice(0, 80);
    if (!room.passIds) room.passIds = new Set();
    if (passId && room.passIds.has(passId)) return;
    if (passId) room.passIds.add(passId);
    const now = Date.now();
    if (me.lastPassAt && now - me.lastPassAt < 1500) return;
    me.lastPassAt = now;
    const db = readDb();
    const user = db.users.find((u) => u.username === me.username);
    let paid = 0;
    let coins = me.coins;
    const tokenUser = userByToken(db, me.token);
    if (user && tokenUser && tokenUser.username === me.username) {
        ensureCoins(user);
        paid = Math.min(PASS_FEE, user.coins);
        user.coins -= paid;
        coins = user.coins;
        me.coins = coins;
        writeDb(db);
    }
    room.passPot = (room.passPot || 0) + paid;
    if (!room.passPaidBy) room.passPaidBy = {};
    room.passPaidBy[me.username] = (room.passPaidBy[me.username] || 0) + paid;
    broadcastRoom(room, "gaplePassPaid", { username: me.username, paid, passPot: room.passPot, pot: (room.pot || 0) + room.passPot });
    socket.emit("coinBalance", { coins });
}

io.on("connection", (socket) => {
    socket.on("presence", (data) => {
        const token = typeof data === "object" && data ? String(data.token || "") : "";
        const db = readDb();
        const user = userByToken(db, token);
        if (!user) return;
        onlineUsers.set(socket.id, user.username);
        ensureCoins(user);
        user.lastSeenAt = new Date().toISOString();
        writeDb(db);
        broadcastOnline();
    });
    socket.on("join", (data) => {
        const token = typeof data === "object" && data ? String(data.token || "") : "";
        const db = readDb();
        const user = userByToken(db, token);
        if (!user) return socket.emit("joinError", "Login dulu ya.");
        players.set(socket.id, spawnPlayer(socket.id, user.username));
        socket.emit("joined", { id: socket.id, arena: ARENA, cell: CELL });
    });

    socket.on("direction", (dir) => {
        const player = players.get(socket.id);
        if (!player || !dir) return;
        const x = Math.sign(Number(dir.x) || 0);
        const y = Math.sign(Number(dir.y) || 0);
        if (x === -player.dir.x && y === -player.dir.y) return;
        if (x === 0 && y === 0) return;
        player.nextDir = { x, y };
    });


    socket.on("poolQueue", (data) => {
        const entry = parseEntry(data);
        const err = entryError(entry);
        if (err) return socket.emit("poolError", err);
        const waiting = poolQueue.find((p) => p.id !== socket.id && p.bet === entry.bet && p.username !== entry.username);
        if (!waiting) {
            if (!poolQueue.some((p) => p.id === socket.id)) poolQueue.push({ id: socket.id, ...entry });
            socket.emit("poolWaiting", { bet: entry.bet });
            return;
        }
        poolQueue.splice(poolQueue.indexOf(waiting), 1);
        const room = { code: poolRoomCode(), bet: entry.bet, players: [waiting, { id: socket.id, ...entry }] };
        poolRooms.set(room.code, room);
        socket.data.poolRoom = room.code;
        const other = io.sockets.sockets.get(waiting.id);
        if (other) other.data.poolRoom = room.code;
        if (!poolStart(room)) poolRooms.delete(room.code);
    });

    socket.on("poolCreate", (data) => {
        const entry = parseEntry(data);
        const err = entryError(entry);
        if (err) return socket.emit("poolError", err);
        const room = { code: poolRoomCode(), bet: entry.bet, players: [{ id: socket.id, ...entry }] };
        poolRooms.set(room.code, room);
        socket.data.poolRoom = room.code;
        socket.emit("poolRoom", { code: room.code, bet: room.bet });
    });

    socket.on("poolJoin", (data) => {
        const code = String(data?.code || "").trim().toUpperCase();
        const entry = parseEntry(data);
        const room = poolRooms.get(code);
        if (!room) return socket.emit("poolError", "Kode ruangan tidak ditemukan.");
        const err = entryError(entry);
        if (err) return socket.emit("poolError", err);
        if (room.players.length >= 2) return socket.emit("poolError", "Ruangan sudah penuh.");
        if (room.players[0].id === socket.id) return socket.emit("poolError", "Itu ruangan kamu sendiri.");
        if (room.players.some((pl) => pl.username === entry.username)) return socket.emit("poolError", "Kamu sudah di ruangan ini.");
        if ((room.bet || 0) !== entry.bet) return socket.emit("poolError", "Taruhan ruangan ini " + (room.bet || 0) + " koin. Pilih taruhan " + (room.bet || 0) + " dulu, terus gabung lagi.");
        room.players.push({ id: socket.id, ...entry });
        socket.data.poolRoom = room.code;
        if (!poolStart(room)) {
            room.players.pop();
            socket.data.poolRoom = null;
        }
    });

    socket.on("poolStand", (data) => handleStand(socket, "pool", !!data?.standing));
    socket.on("poolLeave", () => handleLeave(socket, "pool"));
    socket.on("poolBetProposal", (data) => handleBetProposal(socket, "pool", data));
    socket.on("poolBetResponse", (data) => handleBetResponse(socket, "pool", data));

    socket.on("poolResult", (data) => {
        reportResult(socket, poolRooms.get(socket.data.poolRoom), "pool", data?.winner);
    });

    socket.on("poolShot", (shot) => {
        const room = poolRooms.get(socket.data.poolRoom);
        if (!room) return;
        room.players.forEach((player) => {
            if (player.id !== socket.id) io.to(player.id).emit("poolShot", shot);
        });
    });

    socket.on("poolState", (state) => {
        const room = poolRooms.get(socket.data.poolRoom);
        if (!room) return;
        room.players.forEach((player) => {
            if (player.id !== socket.id) io.to(player.id).emit("poolState", state);
        });
    });


    socket.on("gapleQueue", (data) => {
        const entry = parseEntry(data);
        const err = entryError(entry);
        if (err) return socket.emit("gapleError", err);
        if (!gapleQueue.some((p) => p.id === socket.id)) gapleQueue.push({ id: socket.id, ...entry });
        const sameBet = gapleQueue.filter((p) => p.bet === entry.bet);
        sameBet.forEach((p) => io.to(p.id).emit("gapleWaiting", { count: sameBet.length, bet: entry.bet }));
        const unique = [];
        const seen = new Set();
        for (const p of sameBet) {
            if (seen.has(p.username)) continue;
            seen.add(p.username);
            unique.push(p);
        }
        if (unique.length < 5) return;
        const chosen = unique.slice(0, 5);
        chosen.forEach((p) => gapleQueue.splice(gapleQueue.indexOf(p), 1));
        const room = { code: poolRoomCode(), bet: entry.bet, players: chosen };
        gapleRooms.set(room.code, room);
        chosen.forEach((player) => {
            const member = io.sockets.sockets.get(player.id);
            if (member) member.data.gapleRoom = room.code;
        });
        if (!gapleStart(room)) gapleRooms.delete(room.code);
    });

    socket.on("gapleCreate", (data) => {
        const entry = parseEntry(data);
        const err = entryError(entry);
        if (err) return socket.emit("gapleError", err);
        const room = { code: poolRoomCode(), bet: entry.bet, players: [{ id: socket.id, ...entry }] };
        gapleRooms.set(room.code, room);
        socket.data.gapleRoom = room.code;
        socket.emit("gapleRoom", { code: room.code, bet: room.bet });
    });

    socket.on("gapleJoin", (data) => {
        const code = String(data?.code || "").trim().toUpperCase();
        const entry = parseEntry(data);
        const room = gapleRooms.get(code);
        if (!room) return socket.emit("gapleError", "Kode ruangan tidak ditemukan.");
        const err = entryError(entry);
        if (err) return socket.emit("gapleError", err);
        if (room.started) return socket.emit("gapleError", "Permainan sudah mulai.");
        if (room.players.length >= 5) return socket.emit("gapleError", "Ruangan sudah penuh 5 pemain.");
        if (room.players.some((p) => p.id === socket.id || p.username === entry.username)) return socket.emit("gapleError", "Kamu sudah di ruangan ini.");
        if ((room.bet || 0) !== entry.bet) return socket.emit("gapleError", "Taruhan ruangan ini " + (room.bet || 0) + " koin. Pilih taruhan " + (room.bet || 0) + " dulu, terus gabung lagi.");
        room.players.push({ id: socket.id, ...entry });
        socket.data.gapleRoom = room.code;
        room.players.forEach((player) => io.to(player.id).emit("gapleRoomPlayers", { code: room.code, bet: room.bet || 0, players: room.players.map((p) => p.username) }));
        if (room.players.length >= 5 && !gapleStart(room)) gapleRooms.delete(room.code);
    });

    socket.on("gapleBegin", () => {
        const room = gapleRooms.get(socket.data.gapleRoom);
        if (!room || room.players[0].id !== socket.id || room.players.length < 2) return;
        if (!gapleStart(room)) gapleRooms.delete(room.code);
    });

    socket.on("gapleStand", (data) => handleStand(socket, "gaplek", !!data?.standing));
    socket.on("gapleLeave", () => handleLeave(socket, "gaplek"));
    socket.on("gapleBetProposal", (data) => handleBetProposal(socket, "gaplek", data));
    socket.on("gapleBetResponse", (data) => handleBetResponse(socket, "gaplek", data));
    socket.on("gaplePass", (data) => handleGaplePass(socket, data));

    socket.on("gapleResult", (data) => {
        reportResult(socket, gapleRooms.get(socket.data.gapleRoom), "gaplek", data?.winner);
    });

    socket.on("gapleMove", (move) => {
        const room = gapleRooms.get(socket.data.gapleRoom);
        if (!room) return;
        room.players.forEach((player) => {
            if (player.id !== socket.id) io.to(player.id).emit("gapleMove", move);
        });
    });

    socket.on("gapleState", (state) => {
        const room = gapleRooms.get(socket.data.gapleRoom);
        if (!room) return;
        room.players.forEach((player) => {
            if (player.id !== socket.id) io.to(player.id).emit("gapleState", state);
        });
    });

    socket.on("disconnect", () => {
        players.delete(socket.id);
        const goneName = onlineUsers.get(socket.id);
        onlineUsers.delete(socket.id);
        if (goneName && ![...onlineUsers.values()].includes(goneName)) {
            const user = findUser(goneName);
            if (user) {
                user.lastSeenAt = new Date().toISOString();
                saveUser(user);
            }
        }
        broadcastOnline();
        const queueIndex = poolQueue.findIndex((p) => p.id === socket.id);
        if (queueIndex >= 0) poolQueue.splice(queueIndex, 1);
        const gapleQueueIndex = gapleQueue.findIndex((p) => p.id === socket.id);
        if (gapleQueueIndex >= 0) gapleQueue.splice(gapleQueueIndex, 1);
        handleLeave(socket, "pool");
        handleLeave(socket, "gaplek");
    });
});

setInterval(() => {
    for (const player of players.values()) {
        player.dir = player.nextDir;
        const head = {
            x: player.body[0].x + player.dir.x * CELL,
            y: player.body[0].y + player.dir.y * CELL
        };
        if (head.x < 0) head.x = ARENA - CELL;
        if (head.x >= ARENA) head.x = 0;
        if (head.y < 0) head.y = ARENA - CELL;
        if (head.y >= ARENA) head.y = 0;
        player.body.unshift(head);
        if (head.x === food.x && head.y === food.y) {
            player.score += 10;
            food = randomFood();
        } else {
            player.body.pop();
        }
        const hitSelf = player.body.slice(1).some((part) => part.x === head.x && part.y === head.y);
        if (hitSelf) {
            const fresh = spawnPlayer(player.id, player.username);
            fresh.score = 0;
            players.set(player.id, fresh);
        }
    }
    io.emit("state", {
        food,
        players: [...players.values()].map((p) => ({
            id: p.id,
            username: p.username,
            color: p.color,
            score: p.score,
            body: p.body
        }))
    });
}, 140);

if (require.main === module) {
    server.listen(PORT, config.host || "0.0.0.0", () => {
        console.log("MiniGame jalan di port " + PORT);
    });
}

module.exports = app;


app.post("/api/profile", (req, res) => {
    const db = readDb();
    const user = authUser(req, db);
    if (!user) return res.status(401).json({ ok: false });
    const photo = String(req.body.profilePhoto || "");
    const background = String(req.body.background || "");
    if (photo && !photo.startsWith("data:image/")) return res.status(400).json({ ok: false, error: "Foto tidak valid." });
    if (background && !background.startsWith("data:image/")) return res.status(400).json({ ok: false, error: "Background tidak valid." });
    if (photo.length > 3000000 || background.length > 3000000) return res.status(413).json({ ok: false, error: "Gambar terlalu besar, maksimal sekitar 2MB." });
    if (photo) user.profilePhoto = photo;
    if (background) user.background = background;
    writeDb(db);
    res.json({ ok: true, user: publicUser(user) });
});
