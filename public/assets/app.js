const MG = (() => {
    const token = () => localStorage.getItem("minigame_token") || "";
    const fmt = (n) => Number(n || 0).toLocaleString("id-ID");
    const levelOf = (total) => Math.floor(Math.sqrt(Math.max(0, total || 0) / 100)) + 1;
    const xpPct = (total) => {
        const t = Math.max(0, total || 0);
        const lv = levelOf(t);
        const cur = (lv - 1) * (lv - 1) * 100;
        const next = lv * lv * 100;
        return Math.min(100, Math.round(((t - cur) / (next - cur)) * 100));
    };
    const avatarFor = (user) => {
        if (user && user.profilePhoto) return user.profilePhoto;
        const name = encodeURIComponent((user && user.username) || "Pemain");
        return "https://api.dicebear.com/9.x/adventurer/svg?seed=" + name;
    };
    let meCache = null;
    async function me() {
        if (meCache) return meCache;
        const res = await fetch("/api/me", { headers: { Authorization: "Bearer " + token() } });
        const data = await res.json();
        if (!data.ok) throw new Error("belum login");
        meCache = data;
        return data;
    }
    function toast(text) {
        let el = document.getElementById("mgToast");
        if (!el) {
            el = document.createElement("div");
            el.id = "mgToast";
            el.className = "toast";
            document.body.appendChild(el);
        }
        el.textContent = text;
        el.classList.add("show");
        setTimeout(() => el.classList.remove("show"), 3600);
    }
    function fillUser(data) {
        const u = data.user;
        document.querySelectorAll("[data-username]").forEach((el) => { el.textContent = u.username; });
        document.querySelectorAll("[data-coins]").forEach((el) => { el.textContent = fmt(u.coins); });
        document.querySelectorAll("[data-avatar]").forEach((el) => { el.src = avatarFor(u); });
        document.querySelectorAll("[data-level]").forEach((el) => { el.textContent = "Lv. " + levelOf(u.totalScore); });
        document.querySelectorAll("[data-xp]").forEach((el) => { el.style.width = xpPct(u.totalScore) + "%"; });
        if (u.background) {
            document.body.classList.add("has-user-bg");
            document.body.style.setProperty("--user-bg", "url(" + u.background + ")");
        }
        renderDaily(u);
    }
    function renderDaily(u) {
        document.querySelectorAll("[data-daily]").forEach((box) => {
            const btn = box.querySelector("[data-daily-btn]");
            const note = box.querySelector("[data-daily-note]");
            const d = u.dailyClaim || {};
            if (!btn || !note) return;
            if (d.available) {
                btn.disabled = false;
                btn.textContent = "Klaim " + fmt(d.amount) + " Koin";
                note.textContent = "Koin kamu di bawah " + fmt(d.threshold) + ". Klaim gratis hari ini, tanpa topup.";
            } else if (u.coins >= (d.threshold || 100)) {
                btn.disabled = true;
                btn.textContent = "Klaim Harian";
                note.textContent = "Klaim harian muncul kalau koin kamu di bawah " + fmt(d.threshold || 100) + ". Sekarang koinmu masih cukup buat main.";
            } else {
                btn.disabled = true;
                btn.textContent = "Sudah Klaim";
                const ms = Math.max(0, new Date(d.nextAt).getTime() - Date.now());
                const h = Math.floor(ms / 3600000);
                const m = Math.floor((ms % 3600000) / 60000);
                note.textContent = "Sudah klaim hari ini. Klaim lagi besok, sekitar " + h + " jam " + m + " menit lagi (WIB).";
            }
        });
    }
    async function claimDaily() {
        const res = await fetch("/api/coins/daily", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + token() },
            body: "{}"
        });
        const data = await res.json();
        if (!data.ok) { toast(data.error || "Belum bisa klaim."); return; }
        meCache = null;
        const fresh = await me();
        fillUser(fresh);
        toast("Dapat " + fmt(data.amount) + " koin harian. Saldo sekarang " + fmt(data.user.coins) + " koin.");
    }
    function initChrome() {
        const hb = document.getElementById("hamburgerBtn");
        if (hb) hb.addEventListener("click", () => {
            document.getElementById("menuDrawer").classList.add("open");
            document.getElementById("menuOverlay").classList.add("open");
        });
        const ov = document.getElementById("menuOverlay");
        if (ov) ov.addEventListener("click", () => {
            document.getElementById("menuDrawer").classList.remove("open");
            ov.classList.remove("open");
        });
        document.querySelectorAll("[data-logout]").forEach((b) => b.addEventListener("click", async () => {
            try { await fetch("/api/logout", { method: "POST", headers: { Authorization: "Bearer " + token() }, keepalive: true }); } catch {}
            localStorage.removeItem("minigame_token");
            localStorage.removeItem("minigame_username");
            location.href = "/";
        }));
        document.querySelectorAll("[data-daily-btn]").forEach((b) => b.addEventListener("click", claimDaily));
        if (window.io) {
            const s = io({ transports: ["websocket", "polling"] });
            s.on("connect", () => s.emit("presence", { token: token() }));
            s.on("onlineUsers", (data) => {
                document.querySelectorAll("[data-online]").forEach((el) => { el.textContent = data.count; });
            });
            window.mgPresence = s;
        }
    }
    async function requireLogin() {
        if (!token()) { location.href = "/"; throw new Error("belum login"); }
        try {
            const data = await me();
            fillUser(data);
            return data;
        } catch {
            localStorage.removeItem("minigame_token");
            location.href = "/";
            throw new Error("belum login");
        }
    }
    return { token, fmt, levelOf, xpPct, avatarFor, me, fillUser, toast, initChrome, requireLogin, claimDaily };
})();
