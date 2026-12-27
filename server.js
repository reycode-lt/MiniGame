const express = require("express");
const http = require("http");
const path = require("path");
const mongoose = require("mongoose");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let dbReady = false;
if (process.env.MONGODB_URI) {
    mongoose.connect(process.env.MONGODB_URI, { dbName: "MiniGame" })
        .then(() => {
            dbReady = true;
            console.log("MongoDB tersambung");
        })
        .catch((err) => console.error("MongoDB gagal:", err.message));
} else {
    console.log("MONGODB_URI belum diisi, jalan tanpa database");
}

const userSchema = new mongoose.Schema({
    username: { type: String, required: true, unique: true, trim: true, maxlength: 24 },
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

app.get("/users", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "users.html"));
});

app.get("/pringkat", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "pringkat.html"));
});

app.get("/peringkat", (req, res) => {
    res.redirect("/pringkat");
});

app.get("/api/users", async (req, res) => {
    if (!dbReady) return res.json({ ok: true, db: false, users: [] });
    const users = await User.find().sort({ lastPlayedAt: -1 }).limit(100).lean();
    res.json({ ok: true, db: true, users });
});

app.get("/api/pringkat", async (req, res) => {
    if (!dbReady) return res.json({ ok: true, db: false, peringkat: [] });
    const peringkat = await User.find().sort({ bestScore: -1, totalScore: -1 }).limit(50).lean();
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
    server.listen(PORT, () => {
        console.log("MiniGame jalan di port " + PORT);
    });
}

module.exports = app;
