// Three Hearts — online 1v1 matchmaking + token wager + leaderboard server
//
// Small, dependency-light Express server meant to run on Fly.io (or any
// Node host). Keeps everything server-authoritative so two clients can
// never both "win" the same wager — the server settles each match exactly
// once.
//
// Storage: players are persisted to a JSON file (so the leaderboard
// survives restarts). The matchmaking queue and in-flight matches are
// kept in memory only — that's fine, they're short-lived.
//
// If you attach a Fly Volume, set DATA_DIR to its mount path (e.g. "/data")
// so players.json survives redeploys. Without a volume, player data resets
// whenever the machine restarts/redeploys.

const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json());

// Allow the game (running anywhere) to call this API.
app.use((req, res, next) => {
	res.setHeader("Access-Control-Allow-Origin", "*");
	res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
	res.setHeader("Access-Control-Allow-Headers", "Content-Type");
	if (req.method === "OPTIONS") return res.sendStatus(204);
	next();
});

const PORT = process.env.PORT || 8080;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const PLAYERS_FILE = path.join(DATA_DIR, "players.json");
const QUEUE_TIMEOUT_MS = 30 * 1000;

// ---- persistence (players only) ----

let players = {}; // id -> { id, name, tokens }

function loadPlayers() {
	try {
		if (fs.existsSync(PLAYERS_FILE)) {
			players = JSON.parse(fs.readFileSync(PLAYERS_FILE, "utf8"));
		}
	} catch (err) {
		console.error("Failed to load players.json:", err);
		players = {};
	}
}

let saveScheduled = false;
function savePlayersSoon() {
	if (saveScheduled) return;
	saveScheduled = true;
	setTimeout(() => {
		saveScheduled = false;
		fs.writeFile(PLAYERS_FILE, JSON.stringify(players), (err) => {
			if (err) console.error("Failed to save players.json:", err);
		});
	}, 250);
}

loadPlayers();

// ---- in-memory matchmaking state ----

let queue = []; // [{ id, name, wager, ts }]
const queuedMatchFor = {}; // playerId -> matchId, set once a match is created for them
const matches = {}; // matchId -> { id, player1, player2, name1, name2, wager, level, status, winner }

const RACE_LEVELS = [
	"res://Scenes/level_1.tscn",
	"res://Scenes/level_2.tscn",
	"res://Scenes/level_3.tscn",
	"res://Scenes/level_4.tscn",
	"res://Scenes/level_5.tscn",
];

function sweepStaleQueue() {
	const now = Date.now();
	queue = queue.filter((entry) => now - entry.ts < QUEUE_TIMEOUT_MS);
}
setInterval(sweepStaleQueue, 5000);

function ensurePlayer(id, name, tokens) {
	if (!players[id]) {
		players[id] = { id, name: name || "Player", tokens: typeof tokens === "number" ? tokens : 0 };
		savePlayersSoon();
	} else if (name && players[id].name !== name) {
		players[id].name = name;
		savePlayersSoon();
	}
	return players[id];
}

// ---- routes ----

app.get("/health", (req, res) => res.json({ ok: true }));

// Register/update a player. Seeds their server-side token balance the
// first time they're seen (from whatever the client had locally).
app.post("/players/register", (req, res) => {
	const { id, name, tokens } = req.body || {};
	if (!id) return res.status(400).json({ error: "id required" });
	const player = ensurePlayer(id, name, tokens);
	res.json(player);
});

app.get("/players/:id", (req, res) => {
	const player = players[req.params.id];
	if (!player) return res.status(404).json({ error: "not found" });
	res.json(player);
});

app.get("/leaderboard", (req, res) => {
	const list = Object.values(players)
		.sort((a, b) => b.tokens - a.tokens)
		.slice(0, 50);
	res.json(list);
});

// Join the matchmaking queue. Matches synchronously against anyone
// already waiting on the same wager — Node is single-threaded, so this
// can't double-match two people.
app.post("/queue/join", (req, res) => {
	const { id, name, wager } = req.body || {};
	if (!id || !wager) return res.status(400).json({ error: "id and wager required" });

	const player = ensurePlayer(id, name, 0);
	if (player.tokens < wager) {
		return res.status(400).json({ error: "not enough tokens" });
	}

	sweepStaleQueue();

	const opponentIndex = queue.findIndex((e) => e.wager === wager && e.id !== id);
	if (opponentIndex !== -1) {
		const opponent = queue.splice(opponentIndex, 1)[0];
		const matchId = `${opponent.id}_${id}_${Date.now()}`;
		const level = RACE_LEVELS[Math.floor(Math.random() * RACE_LEVELS.length)];
		const match = {
			id: matchId,
			player1: opponent.id,
			player2: id,
			name1: opponent.name,
			name2: name || "Player",
			wager,
			level,
			status: "pending",
			winner: null,
		};
		matches[matchId] = match;
		queuedMatchFor[opponent.id] = matchId; // opponent's poll picks this up
		return res.json({ status: "matched", matchId, opponentName: opponent.name, wager, level });
	}

	// Remove any stale queue entry for this same id, then queue up.
	queue = queue.filter((e) => e.id !== id);
	queue.push({ id, name: name || "Player", wager, ts: Date.now() });
	res.json({ status: "queued" });
});

app.get("/queue/status/:id", (req, res) => {
	const id = req.params.id;
	const matchId = queuedMatchFor[id];
	if (matchId && matches[matchId]) {
		delete queuedMatchFor[id];
		const m = matches[matchId];
		const isP1 = m.player1 === id;
		return res.json({
			status: "matched",
			matchId,
			opponentName: isP1 ? m.name2 : m.name1,
			wager: m.wager,
			level: m.level,
		});
	}
	sweepStaleQueue();
	const stillWaiting = queue.some((e) => e.id === id);
	res.json({ status: stillWaiting ? "waiting" : "not_found" });
});

app.post("/queue/leave", (req, res) => {
	const { id } = req.body || {};
	queue = queue.filter((e) => e.id !== id);
	res.json({ ok: true });
});

app.get("/match/:id", (req, res) => {
	const match = matches[req.params.id];
	if (!match) return res.status(404).json({ error: "not found" });
	res.json(match);
});

// A player reports the race outcome. Settles tokens exactly once —
// whichever report arrives first wins; the second is a no-op.
app.post("/match/:id/result", (req, res) => {
	const match = matches[req.params.id];
	if (!match) return res.status(404).json({ error: "not found" });
	const { playerId, result } = req.body || {};
	if (!playerId || (result !== "win" && result !== "loss")) {
		return res.status(400).json({ error: "playerId and result ('win'|'loss') required" });
	}

	if (match.status === "finished") {
		return res.json(match); // already settled, ignore
	}

	const otherId = match.player1 === playerId ? match.player2 : match.player1;
	const winnerId = result === "win" ? playerId : otherId;
	const loserId = winnerId === playerId ? otherId : playerId;

	match.status = "finished";
	match.winner = winnerId;

	const winner = ensurePlayer(winnerId, null, 0);
	const loser = ensurePlayer(loserId, null, 0);
	winner.tokens += match.wager;
	loser.tokens = Math.max(0, loser.tokens - match.wager);
	savePlayersSoon();

	res.json(match);
});

app.listen(PORT, () => {
	console.log(`Three Hearts online server listening on :${PORT}`);
});
