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

app.use(express.static(path.join(__dirname, "public")));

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













function hashPassword(password) {
    return crypto.createHash("sha256").update("reycode-minigame:" + password).digest("hex");
}

function publicUser(user) {
    user = user || {};
    return {
        username: user.username,
        bestScore: user.bestScore,
        totalScore: user.totalScore,
        gamesPlayed: user.gamesPlayed,
        wins: user.wins,
        lastPlayedAt: user.lastPlayedAt,
        profilePhoto: user.profilePhoto || "",
        background: user.background || ""
    };
}

app.post("/api/register", (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const password = String(req.body.password || "");
    if (!username || password.length < 4) {
        return res.status(400).json({ ok: false, error: "Username dan password minimal 4 karakter." });
    }
    const existing = findUser(username);
    if (existing && existing.passwordHash) {
        return res.status(409).json({ ok: false, error: "Username sudah dipakai." });
    }
    const token = crypto.randomBytes(24).toString("hex");
    const user = saveUser({
        username,
        passwordHash: hashPassword(password),
        token,
        bestScore: existing?.bestScore || 0,
        totalScore: existing?.totalScore || 0,
        gamesPlayed: existing?.gamesPlayed || 0,
        wins: existing?.wins || 0,
        lastPlayedAt: new Date().toISOString(),
        createdAt: existing?.createdAt || new Date().toISOString()
    });
    res.json({ ok: true, token, user: publicUser(user) });
});

app.post("/api/login", (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const password = String(req.body.password || "");
    const user = findUser(username);
    if (!user || user.passwordHash !== hashPassword(password)) {
        return res.status(401).json({ ok: false, error: "Username atau password salah." });
    }
    user.token = crypto.randomBytes(24).toString("hex");
    saveUser(user);
    res.json({ ok: true, token: user.token, user: publicUser(user) });
});

app.get("/api/me", (req, res) => {
    const token = String(req.headers.authorization || "").replace("Bearer ", "");
    if (!token) return res.status(401).json({ ok: false });
    const db = readDb();
    const user = db.users.find((u) => u.token === token);
    if (!user) return res.status(401).json({ ok: false });
    const rank = db.users.filter((u) => u.bestScore > user.bestScore).length + 1;
    res.json({ ok: true, user: publicUser(user), rank });
});

app.get("/api/users", (req, res) => {
    res.json({ ok: true, db: true, users: onlineList().slice(0, 100) });
});

app.get("/api/pringkat", (req, res) => {
    const peringkat = readDb().users
        .map(publicUser)
        .sort((a, b) => b.bestScore - a.bestScore || b.totalScore - a.totalScore)
        .slice(0, 50);
    res.json({ ok: true, db: true, peringkat });
});

app.post("/api/score", (req, res) => {
    const username = String(req.body.username || "").trim().slice(0, 24);
    const score = Math.max(0, Math.floor(Number(req.body.score) || 0));
    if (!username) return res.status(400).json({ ok: false, error: "username kosong" });
    const db = readDb();
    db.scores.push({ username, score, game: String(req.body.game || "ular"), createdAt: new Date().toISOString() });
    let user = db.users.find((u) => u.username === username);
    if (!user) {
        user = { username, passwordHash: "", token: "", bestScore: 0, totalScore: 0, gamesPlayed: 0, wins: 0, lastPlayedAt: new Date().toISOString(), createdAt: new Date().toISOString() };
        db.users.push(user);
    }
    user.totalScore += score;
    user.gamesPlayed += 1;
    user.bestScore = Math.max(user.bestScore, score);
    user.lastPlayedAt = new Date().toISOString();
    writeDb(db);
    res.json({ ok: true, db: true, user: publicUser(user) });
});

const onlineUsers = new Map();

function onlineList() {
    const online = new Set(onlineUsers.values());
    return readDb().users.map((u) => ({
        username: u.username,
        online: online.has(u.username),
        lastSeenAt: u.lastSeenAt || u.lastPlayedAt || u.createdAt || null
    })).sort((a, b) => Number(b.online) - Number(a.online) || new Date(b.lastSeenAt || 0) - new Date(a.lastSeenAt || 0));
}

function broadcastOnline() {
    const users = onlineList();
    io.emit("onlineUsers", { count: users.filter((u) => u.online).length, users });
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

function poolStart(room) {
    room.players.forEach((player, index) => {
        io.to(player.id).emit("poolStart", {
            room: room.code,
            you: index,
            players: room.players.map((p) => p.username)
        });
    });
}


const gapleQueue = [];
const gapleRooms = new Map();

function gapleStart(room) {
    room.players.forEach((player, index) => {
        io.to(player.id).emit("gapleStart", {
            room: room.code,
            you: index,
            players: room.players.map((p) => p.username)
        });
    });
}

io.on("connection", (socket) => {
    socket.on("presence", (username) => {
        const name = String(username || "").trim().slice(0, 24);
        if (!name) return;
        onlineUsers.set(socket.id, name);
        const user = findUser(name);
        if (user) {
            user.lastSeenAt = new Date().toISOString();
            saveUser(user);
        }
        broadcastOnline();
    });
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


    socket.on("poolQueue", (username) => {
        const name = String(username || "Pemain").trim().slice(0, 24) || "Pemain";
        const waiting = poolQueue.find((p) => p.id !== socket.id);
        if (!waiting) {
            if (!poolQueue.some((p) => p.id === socket.id)) poolQueue.push({ id: socket.id, username: name });
            socket.emit("poolWaiting");
            return;
        }
        poolQueue.splice(poolQueue.indexOf(waiting), 1);
        const room = { code: poolRoomCode(), players: [waiting, { id: socket.id, username: name }] };
        poolRooms.set(room.code, room);
        socket.data.poolRoom = room.code;
        const other = io.sockets.sockets.get(waiting.id);
        if (other) other.data.poolRoom = room.code;
        poolStart(room);
    });

    socket.on("poolCreate", (username) => {
        const name = String(username || "Pemain").trim().slice(0, 24) || "Pemain";
        const room = { code: poolRoomCode(), players: [{ id: socket.id, username: name }] };
        poolRooms.set(room.code, room);
        socket.data.poolRoom = room.code;
        socket.emit("poolRoom", { code: room.code });
    });

    socket.on("poolJoin", (data) => {
        const code = String(data?.code || "").trim().toUpperCase();
        const name = String(data?.username || "Pemain").trim().slice(0, 24) || "Pemain";
        const room = poolRooms.get(code);
        if (!room) return socket.emit("poolError", "Kode ruangan tidak ditemukan.");
        if (room.players.length >= 2) return socket.emit("poolError", "Ruangan sudah penuh.");
        if (room.players[0].id === socket.id) return socket.emit("poolError", "Itu ruangan kamu sendiri.");
        room.players.push({ id: socket.id, username: name });
        socket.data.poolRoom = room.code;
        poolStart(room);
    });

    socket.on("poolShot", (shot) => {
        const gapleQueueIndex = gapleQueue.findIndex((p) => p.id === socket.id);
        if (gapleQueueIndex >= 0) gapleQueue.splice(gapleQueueIndex, 1);
        const gapleRoom = gapleRooms.get(socket.data.gapleRoom);
        if (gapleRoom) {
            gapleRoom.players.forEach((player) => {
                if (player.id !== socket.id) io.to(player.id).emit("gapleLeft");
            });
            gapleRooms.delete(gapleRoom.code);
        }
        const room = poolRooms.get(socket.data.poolRoom);
        if (!room) return;
        room.players.forEach((player) => {
            if (player.id !== socket.id) io.to(player.id).emit("poolShot", shot);
        });
    });

    socket.on("poolState", (state) => {
        const gapleQueueIndex = gapleQueue.findIndex((p) => p.id === socket.id);
        if (gapleQueueIndex >= 0) gapleQueue.splice(gapleQueueIndex, 1);
        const gapleRoom = gapleRooms.get(socket.data.gapleRoom);
        if (gapleRoom) {
            gapleRoom.players.forEach((player) => {
                if (player.id !== socket.id) io.to(player.id).emit("gapleLeft");
            });
            gapleRooms.delete(gapleRoom.code);
        }
        const room = poolRooms.get(socket.data.poolRoom);
        if (!room) return;
        room.players.forEach((player) => {
            if (player.id !== socket.id) io.to(player.id).emit("poolState", state);
        });
    });


    socket.on("gapleQueue", (username) => {
        const name = String(username || "Pemain").trim().slice(0, 24) || "Pemain";
        if (!gapleQueue.some((p) => p.id === socket.id)) gapleQueue.push({ id: socket.id, username: name });
        socket.emit("gapleWaiting", { count: gapleQueue.length });
        gapleQueue.forEach((p) => io.to(p.id).emit("gapleWaiting", { count: gapleQueue.length }));
        if (gapleQueue.length < 5) return;
        const players = gapleQueue.splice(0, 5);
        const room = { code: poolRoomCode(), players };
        gapleRooms.set(room.code, room);
        players.forEach((player) => {
            const member = io.sockets.sockets.get(player.id);
            if (member) member.data.gapleRoom = room.code;
        });
        gapleStart(room);
    });

    socket.on("gapleCreate", (username) => {
        const name = String(username || "Pemain").trim().slice(0, 24) || "Pemain";
        const room = { code: poolRoomCode(), players: [{ id: socket.id, username: name }] };
        gapleRooms.set(room.code, room);
        socket.data.gapleRoom = room.code;
        socket.emit("gapleRoom", { code: room.code });
    });

    socket.on("gapleJoin", (data) => {
        const code = String(data?.code || "").trim().toUpperCase();
        const name = String(data?.username || "Pemain").trim().slice(0, 24) || "Pemain";
        const room = gapleRooms.get(code);
        if (!room) return socket.emit("gapleError", "Kode ruangan tidak ditemukan.");
        if (room.players.length >= 5) return socket.emit("gapleError", "Ruangan sudah penuh 5 pemain.");
        if (room.players.some((p) => p.id === socket.id)) return socket.emit("gapleError", "Kamu sudah di ruangan ini.");
        room.players.push({ id: socket.id, username: name });
        socket.data.gapleRoom = room.code;
        room.players.forEach((player) => io.to(player.id).emit("gapleRoomPlayers", { code: room.code, players: room.players.map((p) => p.username) }));
        if (room.players.length >= 5) gapleStart(room);
    });

    socket.on("gapleBegin", () => {
        const room = gapleRooms.get(socket.data.gapleRoom);
        if (!room || room.players[0].id !== socket.id || room.players.length < 2) return;
        gapleStart(room);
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
        const gapleRoom = gapleRooms.get(socket.data.gapleRoom);
        if (gapleRoom) {
            gapleRoom.players.forEach((player) => {
                if (player.id !== socket.id) io.to(player.id).emit("gapleLeft");
            });
            gapleRooms.delete(gapleRoom.code);
        }
        const room = poolRooms.get(socket.data.poolRoom);
        if (room) {
            room.players.forEach((player) => {
                if (player.id !== socket.id) io.to(player.id).emit("poolLeft");
            });
            poolRooms.delete(room.code);
        }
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
    const token = String(req.headers.authorization || "").replace("Bearer ", "");
    if (!token) return res.status(401).json({ ok: false });
    const db = readDb();
    const user = db.users.find((u) => u.token === token);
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
