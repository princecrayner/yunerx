const crypto = require("crypto");

const User = require("../models/User");
const LiveRoom = require("../models/LiveRoom");

const MAX_TEXT = 300;          // characters in one message
const MIN_GAP_MS = 1500;       // one message every 1.5 seconds per person
const KEEP = 100;              // messages remembered per class

const CODE_PATTERN = /^[a-f0-9]{10}$/;

// The recent messages of each live class, kept in memory only: { code: [messages] }
const history = new Map();

let io = null;

function roomName(code) {
    return "live:" + code;
}

function lobbyName(code) {
    return "livelobby:" + code;
}

// What the students see of a message (never the sender's account id)
function publicView(record) {

    return {
        id: record.id,
        name: record.name,
        text: record.text,
        at: record.at,
        host: record.host
    };

}


function init(server) {

    io = server;

    io.on("connection", (socket) => {

        // A person enters the class chat
        socket.on("liveJoin", async (data, reply) => {

            const answer = typeof reply === "function" ? reply : () => {};

            try {

                const sessionUser = socket.request.session && socket.request.session.user;
                const code = String((data && data.code) || "");

                if (!sessionUser || !CODE_PATTERN.test(code)) {
                    return answer({ error: "Could not open the chat." });
                }

                const user = await User.findById(sessionUser._id).select("username banned").lean();
                const room = await LiveRoom.findOne({ code }).lean();

                if (!user || user.banned) {
                    return answer({ error: "Could not open the chat." });
                }

                if (!room || room.status === "ended") {
                    return answer({ ended: true });
                }

                // announced for later: wait in the lobby until the host starts it
                if (room.status === "scheduled") {

                    socket.join(lobbyName(code));

                    return answer({ scheduled: true });

                }

                if ((room.removed || []).some((id) => String(id) === String(user._id))) {
                    return answer({ removed: true });
                }

                socket.data.live = {
                    code,
                    userId: String(user._id),
                    name: user.username,
                    isHost: String(room.hostId) === String(user._id),
                    lastAt: 0
                };

                socket.join(roomName(code));

                answer({ ok: true, history: (history.get(code) || []).map(publicView) });

            } catch (error) {

                console.error("Live chat join error:", error);

                answer({ error: "Could not open the chat." });

            }

        });


        // A message
        socket.on("liveChat", (data) => {

            const live = socket.data.live;

            // you must have joined, and still be inside the class's chat
            if (!live || !data || !socket.rooms.has(roomName(live.code))) {
                return;
            }

            const text = String(data.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);

            if (!text) {
                return;
            }

            const now = Date.now();

            if (now - live.lastAt < MIN_GAP_MS) {
                socket.emit("liveChatNotice", "Slow down a little.");
                return;
            }

            live.lastAt = now;

            const record = {
                id: crypto.randomBytes(6).toString("hex"),
                userId: live.userId,
                name: live.name,
                text,
                at: now,
                host: live.isHost
            };

            const list = history.get(live.code) || [];

            list.push(record);

            while (list.length > KEEP) {
                list.shift();
            }

            history.set(live.code, list);

            io.to(roomName(live.code)).emit("liveMessage", publicView(record));

        });


        // The host deletes a message
        socket.on("liveDelete", (data) => {

            const live = socket.data.live;

            if (!live || !live.isHost || !data || !socket.rooms.has(roomName(live.code))) {
                return;
            }

            const id = String(data.id || "");
            const list = history.get(live.code) || [];
            const index = list.findIndex((record) => record.id === id);

            if (index === -1) {
                return;
            }

            list.splice(index, 1);

            io.to(roomName(live.code)).emit("liveMessageDeleted", { id });

        });

    });

}


// Who sent a message (used when the host removes someone)
function senderOf(code, messageId) {

    const record = (history.get(code) || []).find((item) => item.id === messageId);

    return record ? record.userId : null;

}

// Takes a person out of the class chat
async function kick(code, userId) {

    if (!io) {
        return;
    }

    const sockets = await io.in(roomName(code)).fetchSockets();

    for (const remote of sockets) {

        if (remote.data && remote.data.live && remote.data.live.userId === userId) {

            remote.emit("liveRemoved");
            remote.leave(roomName(code));

        }

    }

}

// Wipes everything a removed person wrote
function purgeUser(code, userId) {

    const list = history.get(code);

    if (!list || !io) {
        return;
    }

    const keep = [];

    list.forEach((record) => {

        if (record.userId === userId) {
            io.to(roomName(code)).emit("liveMessageDeleted", { id: record.id });
        } else {
            keep.push(record);
        }

    });

    history.set(code, keep);

}

// The class is over: tell everyone, forget the messages
function closeRoom(code) {

    history.delete(code);

    if (!io) {
        return;
    }

    io.to(roomName(code)).emit("liveEnded");
    io.in(roomName(code)).socketsLeave(roomName(code));

}

// The host started a class that was waiting in the lobby
function announceStart(code) {

    if (!io) {
        return;
    }

    io.to(lobbyName(code)).emit("liveStarted");
    io.in(lobbyName(code)).socketsLeave(lobbyName(code));

}

// The host cancelled a class that was waiting in the lobby
function announceCancelled(code) {

    if (!io) {
        return;
    }

    io.to(lobbyName(code)).emit("liveCancelled");
    io.in(lobbyName(code)).socketsLeave(lobbyName(code));

}

module.exports = { init, senderOf, kick, purgeUser, closeRoom, announceStart, announceCancelled };
