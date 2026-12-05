const express = require("express");
const crypto = require("crypto");
const mongoose = require("mongoose");

const router = express.Router();

const User = require("../models/User");
const LiveRoom = require("../models/LiveRoom");
const requireActive = require("../middleware/requireActive");
const livekit = require("../services/livekit");
const liveChat = require("../sockets/liveChat");
const { timeAgo } = require("../utils/marketHelpers");

const MAX_PARTICIPANTS = Number(process.env.LIVE_MAX_PARTICIPANTS) || 25;
const MAX_ROOMS = Number(process.env.LIVE_MAX_ROOMS) || 2;
const MAX_MINUTES = Number(process.env.LIVE_MAX_MINUTES) || 90;
const MAX_SPEAKERS = Number(process.env.LIVE_MAX_SPEAKERS) || 2;

const MAX_CLASSES_PER_DAY = 3;       // classes one person can START in 24 hours
const MAX_SCHEDULED = 3;             // classes one person can have waiting at once
const SCHEDULE_AHEAD_DAYS = 14;
const MIN_LEAD_MINUTES = 5;
const EARLY_START_MINUTES = 30;      // the host can start this long before the scheduled time

const CODE_PATTERN = /^[a-f0-9]{10}$/;

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;


function newCode() {
    return crypto.randomBytes(5).toString("hex");
}

// Ends a class. A class that never went live is only closed (nobody is inside yet).
async function endRoom(room) {

    const wasLive = room.status === "live";

    room.status = "ended";
    room.endedAt = new Date();

    await room.save();

    if (!wasLive) {
        liveChat.announceCancelled(room.code);
        return;
    }

    // the chat is told first, so students see "This class has ended"
    liveChat.closeRoom(room.code);

    // disconnects everyone still inside
    try {
        await livekit.deleteRoom(room.code);
    } catch (error) {
        console.error("LiveKit delete room error:", error.message);
    }

}

// Classes that ran out of time are closed the next time anyone looks
async function endExpiredRooms() {

    const expired = await LiveRoom.find({
        status: { $in: ["live", "scheduled"] },
        expiresAt: { $lte: new Date() }
    });

    for (const room of expired) {
        await endRoom(room);
    }

}

function startedInLastDay(userId) {

    return LiveRoom.countDocuments({
        hostId: userId,
        startedAt: { $gte: new Date(Date.now() - DAY) }
    });

}


// =====================================================
// THE LIST: happening now + coming up
// =====================================================

router.get("/live", async (req, res) => {

    if (!req.session.user) {
        return res.redirect("/login?redirect=/live");
    }

    try {

        await endExpiredRooms();

        const [live, upcoming] = await Promise.all([

            LiveRoom.find({ status: "live" })
                .sort({ startedAt: -1, createdAt: -1 })
                .limit(50)
                .populate("hostId", "username")
                .lean(),

            LiveRoom.find({ status: "scheduled" })
                .sort({ startsAt: 1 })
                .limit(50)
                .populate("hostId", "username")
                .lean()

        ]);

        res.render("live", {
            rooms: live.filter((room) => room.hostId),
            upcoming: upcoming.filter((room) => room.hostId),
            myId: String(req.session.user._id),
            maxParticipants: MAX_PARTICIPANTS,
            maxMinutes: MAX_MINUTES,
            maxScheduled: MAX_SCHEDULED,
            earlyMinutes: EARLY_START_MINUTES,
            timeAgo
        });

    } catch (error) {

        console.error("Live list error:", error);

        res.status(500).send("Unable to load live classes.");

    }

});


// A short summary for the Arena card (this must come before the /live/:code routes)
router.get("/live/summary", async (req, res) => {

    if (!req.session.user) {
        return res.status(401).json({ loginRequired: true });
    }

    try {

        await endExpiredRooms();

        const [liveCount, live, next] = await Promise.all([

            LiveRoom.countDocuments({ status: "live" }),

            LiveRoom.find({ status: "live" })
                .sort({ startedAt: -1 })
                .limit(2)
                .populate("hostId", "username")
                .lean(),

            LiveRoom.find({ status: "scheduled" })
                .sort({ startsAt: 1 })
                .limit(2)
                .populate("hostId", "username")
                .lean()

        ]);

        res.set("Cache-Control", "no-store");

        res.json({
            liveCount,
            live: live
                .filter((room) => room.hostId)
                .map((room) => ({ code: room.code, title: room.title, host: room.hostId.username })),
            next: next
                .filter((room) => room.hostId)
                .map((room) => ({ code: room.code, title: room.title, host: room.hostId.username, startsAt: room.startsAt }))
        });

    } catch (error) {

        console.error("Live summary error:", error);

        res.status(500).json({ error: "Something went wrong." });

    }

});


// =====================================================
// START A CLASS NOW
// =====================================================

router.post("/live/start", requireActive, async (req, res) => {

    try {

        const userId = req.session.user._id;
        const title = String(req.body.title || "").trim();

        if (title.length < 3 || title.length > 80) {
            return res.status(400).json({ error: "Give the class a title (3 to 80 characters)." });
        }

        await endExpiredRooms();

        // already running a class: go back to it
        const current = await LiveRoom.findOne({ hostId: userId, status: "live" }).lean();

        if (current) {
            return res.json({ success: true, code: current.code, existing: true });
        }

        if (await startedInLastDay(userId) >= MAX_CLASSES_PER_DAY) {
            return res.status(429).json({
                error: "You can start up to " + MAX_CLASSES_PER_DAY + " classes a day. Please try again tomorrow."
            });
        }

        if (await LiveRoom.countDocuments({ status: "live" }) >= MAX_ROOMS) {
            return res.status(503).json({ error: "Too many classes are live right now. Please try again later." });
        }

        const code = newCode();

        let room;

        try {

            room = await LiveRoom.create({
                code,
                title,
                hostId: userId,
                status: "live",
                maxParticipants: MAX_PARTICIPANTS,
                startedAt: new Date(),
                expiresAt: new Date(Date.now() + MAX_MINUTES * MINUTE)
            });

        } catch (error) {

            // two taps at the same moment: the database allows only one live class per host
            if (error.code === 11000) {

                const existing = await LiveRoom.findOne({ hostId: userId, status: "live" }).lean();

                if (existing) {
                    return res.json({ success: true, code: existing.code, existing: true });
                }

            }

            throw error;

        }

        try {

            await livekit.createRoom(code, MAX_PARTICIPANTS);

        } catch (error) {

            console.error("LiveKit create room error:", error.message);

            await room.deleteOne();

            return res.status(502).json({ error: "Could not start the class. Please try again." });

        }

        res.json({ success: true, code });

    } catch (error) {

        console.error("Start class error:", error);

        res.status(500).json({ error: "Something went wrong. Please try again." });

    }

});


// =====================================================
// ANNOUNCE A CLASS FOR LATER
// =====================================================

router.post("/live/schedule", requireActive, async (req, res) => {

    try {

        const userId = req.session.user._id;
        const title = String(req.body.title || "").trim();
        const when = new Date(String(req.body.startsAt || ""));

        if (title.length < 3 || title.length > 80) {
            return res.status(400).json({ error: "Give the class a title (3 to 80 characters)." });
        }

        if (isNaN(when.getTime())) {
            return res.status(400).json({ error: "Choose a date and time." });
        }

        const now = Date.now();

        if (when.getTime() < now + MIN_LEAD_MINUTES * MINUTE) {
            return res.status(400).json({ error: "Choose a time at least " + MIN_LEAD_MINUTES + " minutes from now." });
        }

        if (when.getTime() > now + SCHEDULE_AHEAD_DAYS * DAY) {
            return res.status(400).json({ error: "You can schedule up to " + SCHEDULE_AHEAD_DAYS + " days ahead." });
        }

        await endExpiredRooms();

        const waiting = await LiveRoom.countDocuments({ hostId: userId, status: "scheduled" });

        if (waiting >= MAX_SCHEDULED) {
            return res.status(429).json({
                error: "You can have up to " + MAX_SCHEDULED + " scheduled classes. Cancel one first."
            });
        }

        const room = await LiveRoom.create({
            code: newCode(),
            title,
            hostId: userId,
            status: "scheduled",
            maxParticipants: MAX_PARTICIPANTS,
            startsAt: when,
            expiresAt: new Date(when.getTime() + MAX_MINUTES * MINUTE)
        });

        res.json({ success: true, code: room.code });

    } catch (error) {

        console.error("Schedule class error:", error);

        res.status(500).json({ error: "Something went wrong. Please try again." });

    }

});


// =====================================================
// THE CLASSROOM PAGE (also the waiting room before a class starts)
// =====================================================

router.get("/live/:code", async (req, res) => {

    if (!req.session.user) {
        return res.redirect("/login?redirect=" + encodeURIComponent(req.originalUrl));
    }

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).send("Class not found.");
        }

        const room = await LiveRoom.findOne({ code }).populate("hostId", "username").lean();

        if (!room || !room.hostId) {
            return res.status(404).send("Class not found.");
        }

        const expired = new Date(room.expiresAt) <= new Date();
        const state = room.status === "ended" || expired ? "ended" : room.status;

        const startsAt = room.startsAt ? new Date(room.startsAt) : null;

        res.render("liveroom", {
            room,
            hostName: room.hostId.username,
            isHost: String(room.hostId._id) === String(req.session.user._id),
            state,
            startsAt: startsAt ? startsAt.toISOString() : "",
            earliestStart: startsAt ? new Date(startsAt.getTime() - EARLY_START_MINUTES * MINUTE).toISOString() : "",
            earlyMinutes: EARLY_START_MINUTES,
            maxSpeakers: MAX_SPEAKERS
        });

    } catch (error) {

        console.error("Classroom page error:", error);

        res.status(500).send("Unable to load this class.");

    }

});


// Where a class stands (the waiting room checks this now and then, as a backup)
router.get("/live/:code/state", async (req, res) => {

    if (!req.session.user) {
        return res.status(401).json({ loginRequired: true });
    }

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code }).select("status expiresAt").lean();

        res.set("Cache-Control", "no-store");

        if (!room) {
            return res.json({ status: "ended" });
        }

        const expired = new Date(room.expiresAt) <= new Date();

        res.json({ status: room.status === "ended" || expired ? "ended" : room.status });

    } catch (error) {

        console.error("Live state error:", error);

        res.status(500).json({ error: "Something went wrong." });

    }

});


// =====================================================
// THE HOST STARTS A CLASS THAT WAS ANNOUNCED
// =====================================================

router.post("/live/:code/go", requireActive, async (req, res) => {

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code });

        if (!room || room.status === "ended") {
            return res.status(410).json({ error: "This class has ended." });
        }

        const userId = String(req.session.user._id);

        if (String(room.hostId) !== userId) {
            return res.status(403).json({ error: "Only the host can start this class." });
        }

        // already live: nothing to do
        if (room.status === "live") {
            return res.json({ success: true });
        }

        if (room.expiresAt <= new Date()) {
            await endRoom(room);
            return res.status(410).json({ error: "This class has ended." });
        }

        if (Date.now() < room.startsAt.getTime() - EARLY_START_MINUTES * MINUTE) {
            return res.status(400).json({
                error: "You can start this class " + EARLY_START_MINUTES + " minutes before the scheduled time."
            });
        }

        const running = await LiveRoom.findOne({ hostId: userId, status: "live" }).lean();

        if (running) {
            return res.status(409).json({ error: "You already have a class running. End it first." });
        }

        if (await startedInLastDay(room.hostId) >= MAX_CLASSES_PER_DAY) {
            return res.status(429).json({
                error: "You can start up to " + MAX_CLASSES_PER_DAY + " classes a day. Please try again tomorrow."
            });
        }

        if (await LiveRoom.countDocuments({ status: "live" }) >= MAX_ROOMS) {
            return res.status(503).json({ error: "Too many classes are live right now. Please try again later." });
        }

        let updated;

        try {

            updated = await LiveRoom.findOneAndUpdate(
                { _id: room._id, status: "scheduled" },
                {
                    status: "live",
                    startedAt: new Date(),
                    expiresAt: new Date(Date.now() + MAX_MINUTES * MINUTE)
                },
                { new: true }
            );

        } catch (error) {

            if (error.code === 11000) {
                return res.status(409).json({ error: "You already have a class running. End it first." });
            }

            throw error;

        }

        // a second tap got there first
        if (!updated) {
            return res.json({ success: true });
        }

        try {

            await livekit.createRoom(updated.code, updated.maxParticipants);

        } catch (error) {

            console.error("LiveKit create room error:", error.message);

            await LiveRoom.updateOne(
                { _id: updated._id },
                { status: "scheduled", startedAt: null, expiresAt: room.expiresAt }
            );

            return res.status(502).json({ error: "Could not start the class. Please try again." });

        }

        // everyone waiting on the page is let in
        liveChat.announceStart(updated.code);

        res.json({ success: true });

    } catch (error) {

        console.error("Go live error:", error);

        res.status(500).json({ error: "Something went wrong. Please try again." });

    }

});


// =====================================================
// CANCEL A CLASS THAT HAS NOT STARTED (the host, or an admin)
// =====================================================

router.post("/live/:code/cancel", requireActive, async (req, res) => {

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code });

        if (!room) {
            return res.status(404).json({ error: "Class not found." });
        }

        const userId = String(req.session.user._id);

        const me = await User.findById(userId).select("isAdmin").lean();

        if (String(room.hostId) !== userId && !(me && me.isAdmin)) {
            return res.status(403).json({ error: "Only the host can cancel this class." });
        }

        if (room.status !== "scheduled") {
            return res.status(400).json({ error: "Only a class that has not started can be cancelled." });
        }

        await room.deleteOne();

        liveChat.announceCancelled(room.code);

        res.json({ success: true });

    } catch (error) {

        console.error("Cancel class error:", error);

        res.status(500).json({ error: "Something went wrong." });

    }

});


// =====================================================
// JOIN: a pass for this person (the host may publish, everyone else only watches)
// =====================================================

router.post("/live/:code/token", requireActive, async (req, res) => {

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code });

        if (!room || room.status === "ended") {
            return res.status(410).json({ error: "This class has ended." });
        }

        if (room.status === "scheduled") {
            return res.status(409).json({ error: "This class has not started yet." });
        }

        if (room.expiresAt <= new Date()) {
            await endRoom(room);
            return res.status(410).json({ error: "This class has ended." });
        }

        const userId = String(req.session.user._id);

        // a student the host removed cannot come back
        if ((room.removed || []).some((id) => String(id) === userId)) {
            return res.status(403).json({ error: "You were removed from this class." });
        }

        const isHost = String(room.hostId) === userId;

        const user = await User.findById(userId).select("username").lean();

        // A short-lived pass: people already inside stay connected (LiveKit renews their pass),
        // but a removed student's old pass stops working quickly.
        const token = await livekit.makeToken({
            identity: userId,
            name: user.username,
            room: room.code,
            canPublish: isHost,
            canUpdateOwnMetadata: !isHost,     // students use it to raise their hand
            ttl: 10 * 60
        });

        res.set("Cache-Control", "no-store");

        res.json({ token, url: livekit.publicUrl(), isHost });

    } catch (error) {

        console.error("Live token error:", error);

        res.status(500).json({ error: "Could not join the class. Please try again." });

    }

});


// =====================================================
// END A CLASS (the host, or an admin)
// =====================================================

router.post("/live/:code/end", requireActive, async (req, res) => {

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code });

        if (!room) {
            return res.status(404).json({ error: "Class not found." });
        }

        const userId = String(req.session.user._id);

        const me = await User.findById(userId).select("isAdmin").lean();

        if (String(room.hostId) !== userId && !(me && me.isAdmin)) {
            return res.status(403).json({ error: "Only the host can end this class." });
        }

        if (room.status === "live") {
            await endRoom(room);
        }

        res.json({ success: true });

    } catch (error) {

        console.error("End class error:", error);

        res.status(500).json({ error: "Something went wrong." });

    }

});


// =====================================================
// THE HOST CHOOSES WHO SPEAKS
// =====================================================

router.post("/live/:code/speakers", requireActive, async (req, res) => {

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code });

        if (!room || room.status !== "live") {
            return res.status(410).json({ error: "This class has ended." });
        }

        const userId = String(req.session.user._id);

        if (String(room.hostId) !== userId) {
            return res.status(403).json({ error: "Only the host can choose who speaks." });
        }

        const identity = String(req.body.identity || "");
        const allow = req.body.allow === true || req.body.allow === "true";

        if (!mongoose.isValidObjectId(identity) || identity === userId) {
            return res.status(400).json({ error: "Invalid request." });
        }

        if (allow) {

            const speaking = await livekit.countSpeakers(room.code, userId);

            if (speaking >= MAX_SPEAKERS) {
                return res.status(409).json({
                    error: "Only " + MAX_SPEAKERS + " students can speak at once. Stop one first."
                });
            }

        }

        try {

            await livekit.setSpeaker(room.code, identity, allow);

        } catch (error) {

            console.error("LiveKit speaker error:", error.message);

            return res.status(404).json({ error: "That student is no longer in the class." });

        }

        res.json({ success: true });

    } catch (error) {

        console.error("Speakers error:", error);

        res.status(500).json({ error: "Something went wrong. Please try again." });

    }

});


// =====================================================
// THE HOST REMOVES A STUDENT (chosen from one of their chat messages)
// =====================================================

router.post("/live/:code/remove", requireActive, async (req, res) => {

    try {

        const code = String(req.params.code);

        if (!CODE_PATTERN.test(code)) {
            return res.status(404).json({ error: "Class not found." });
        }

        const room = await LiveRoom.findOne({ code });

        if (!room || room.status !== "live") {
            return res.status(410).json({ error: "This class has ended." });
        }

        const userId = String(req.session.user._id);

        if (String(room.hostId) !== userId) {
            return res.status(403).json({ error: "Only the host can remove someone." });
        }

        const targetId = liveChat.senderOf(room.code, String(req.body.messageId || ""));

        if (!targetId) {
            return res.status(404).json({ error: "That message has already gone." });
        }

        if (targetId === userId) {
            return res.status(400).json({ error: "You cannot remove yourself." });
        }

        // first, so they cannot get a new pass even for a moment
        await LiveRoom.updateOne({ _id: room._id }, { $addToSet: { removed: targetId } });

        try {
            await livekit.removeParticipant(room.code, targetId);
        } catch (error) {
            // they may already have left the video
        }

        await liveChat.kick(room.code, targetId);

        liveChat.purgeUser(room.code, targetId);

        res.json({ success: true });

    } catch (error) {

        console.error("Remove student error:", error);

        res.status(500).json({ error: "Something went wrong. Please try again." });

    }

});

module.exports = router;
