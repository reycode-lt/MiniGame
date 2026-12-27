const express = require("express");
const http = require("http");
const path = require("path");
const mongoose = require("mongoose");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const config = require("./config");
const PORT = process.env.PORT || process.env.SERVER_PORT || config.port || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let dbReady = false;
let dbPromise = null;
async function connectDb() {
    if (mongoose.connection.readyState === 1) {
        dbReady = true;
        return true;
    }
    if (!process.env.MONGODB_URI) return false;
    if (!dbPromise) {
        dbPromise = mongoose.connect(process.env.MONGODB_URI, { dbName: "MiniGame", serverSelectionTimeoutMS: 8000 })
            .then(() => {
                dbReady = true;
                console.log("MongoDB tersambung");
                return true;
            })
            .catch((err) => {
                dbPromise = null;
                console.error("MongoDB gagal:", err.message);
                return false;
            });
    }
    return dbPromise;
}
connectDb();

app.use(async (req, res, next) => {
    if (req.path.startsWith("/api/")) {
        await connectDb();
    }
    next();
});

const userSchema = new mongoose.Schema({
    username: { type: String, required: true, unique: true, trim: true, maxlength: 24 },
    passwordHash: { type: String, default: "" },
    token: { type: String, default: "" },
    bestScore: { type: Number, default: 0 },
    totalScore: { type: Number, default: 0 },
    gamesPlayed: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    lastPlayedAt: { type: Date, default: Date.now }
}, { timestamps: true });
const User = mongoose.models.User || mongoose.model("User", userSchema);

const scoreSchema = new mongoose.Schema({
    username: { type: String, required: true, trim: true, maxlength: 24 },
    score: { type: Number, required: true },
    game: { type: String, default: "ular" }
}, { timestamps: true });
const Score = mongoose.models.Score || mongoose.model("Score", scoreSchema);

app.get("/game", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "game.html"));
});

app.get("/game/ular", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "ular.html"));
});

app.get("/dashboard", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "dashboard.html"));
});

app.get("/rank", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "rank.html"));
});

app.get("/users", (req, res) => {
    res.redirect("/dashboard");
});

app.get("/pringkat", (req, res) => {
    res.redirect("/rank");
});

app.get("/peringkat", (req, res) => {
    res.redirect("/rank");
});

function hashPassword(password) {
    return crypto.createHash("sha256").update("reycode-minigame:" + password).digest("hex");
}

function publicUser(user) {
    return {
        username: user.username,
        bestScore: user.bestScore,
        totalScore: user.totalScore,
        gamesPlayed: user.gamesPlayed,
        wins: user.wins,
        lastPlayedAt: user.lastPlayedAt
    };
}

app.post("/api/register", async (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const password = String(req.body.password || "");
    if (!username || password.length < 4) {
        return res.status(400).json({ ok: false, error: "Username dan password minimal 4 karakter." });
    }
    if (!dbReady) return res.status(503).json({ ok: false, error: "Database belum tersambung." });
    const existing = await User.findOne({ username });
    if (existing && existing.passwordHash) {
        return res.status(409).json({ ok: false, error: "Username sudah dipakai." });
    }
    const token = crypto.randomBytes(24).toString("hex");
    const user = await User.findOneAndUpdate(
        { username },
        { $set: { passwordHash: hashPassword(password), token } },
        { upsert: true, new: true }
    );
    res.json({ ok: true, token, user: publicUser(user) });
});

app.post("/api/login", async (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const password = String(req.body.password || "");
    if (!dbReady) return res.status(503).json({ ok: false, error: "Database belum tersambung." });
    const user = await User.findOne({ username });
    if (!user || user.passwordHash !== hashPassword(password)) {
        return res.status(401).json({ ok: false, error: "Username atau password salah." });
    }
    user.token = crypto.randomBytes(24).toString("hex");
    await user.save();
    res.json({ ok: true, token: user.token, user: publicUser(user) });
});

app.get("/api/me", async (req, res) => {
    const token = String(req.headers.authorization || "").replace("Bearer ", "");
    if (!dbReady || !token) return res.status(401).json({ ok: false });
    const user = await User.findOne({ token });
    if (!user) return res.status(401).json({ ok: false });
    const rank = await User.countDocuments({ bestScore: { $gt: user.bestScore } }) + 1;
    res.json({ ok: true, user: publicUser(user), rank });
});

app.get("/api/users", async (req, res) => {
    if (!dbReady) return res.json({ ok: true, db: false, users: [] });
    const users = await User.find().select("-passwordHash -token").sort({ lastPlayedAt: -1 }).limit(100).lean();
    res.json({ ok: true, db: true, users });
});

app.get("/api/pringkat", async (req, res) => {
    if (!dbReady) return res.json({ ok: true, db: false, peringkat: [] });
    const peringkat = await User.find().select("-passwordHash -token").sort({ bestScore: -1, totalScore: -1 }).limit(50).lean();
    res.json({ ok: true, db: true, peringkat });
});

app.post("/api/score", async (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const score = Math.max(0, Math.floor(Number(req.body.score) || 0));
    if (!username) return res.status(400).json({ ok: false, error: "username kosong" });
    if (!dbReady) return res.json({ ok: true, db: false });
    await Score.create({ username, score, game: String(req.body.game || "ular") });
    const user = await User.findOneAndUpdate(
        { username },
        {
            $inc: { totalScore: score, gamesPlayed: 1 },
            $max: { bestScore: score },
            $set: { lastPlayedAt: new Date() }
        },
        { upsert: true, new: true }
    );
    res.json({ ok: true, db: true, user });
});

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

io.on("connection", (socket) => {
    socket.on("join", (username) => {
        const name = String(username || "Pemain").trim().slice(0, 24) || "Pemain";
        players.set(socket.id, spawnPlayer(socket.id, name));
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

    socket.on("disconnect", () => {
        players.delete(socket.id);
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
