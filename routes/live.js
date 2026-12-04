const express = require("express");
const crypto = require("crypto");

const router = express.Router();

const User = require("../models/User");
const LiveRoom = require("../models/LiveRoom");
const requireActive = require("../middleware/requireActive");
const livekit = require("../services/livekit");
const { timeAgo } = require("../utils/marketHelpers");
const mongoose = require("mongoose");
const liveChat = require("../sockets/liveChat");

const MAX_PARTICIPANTS = Number(process.env.LIVE_MAX_PARTICIPANTS) || 25;
const MAX_ROOMS = Number(process.env.LIVE_MAX_ROOMS) || 2;
const MAX_MINUTES = Number(process.env.LIVE_MAX_MINUTES) || 90;
const MAX_CLASSES_PER_DAY = 3;
const MAX_SPEAKERS = Number(process.env.LIVE_MAX_SPEAKERS) || 2;

const CODE_PATTERN = /^[a-f0-9]{10}$/;


// Ends a class and sends everyone still inside out of it
async function endRoom(room) {

    room.status = "ended";
    room.endedAt = new Date();

    await room.save();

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

    const expired = await LiveRoom.find({ status: "live", expiresAt: { $lte: new Date() } });

    for (const room of expired) {
        await endRoom(room);
    }

}


// =====================================================
// THE LIST OF CLASSES
// =====================================================

router.get("/live", async (req, res) => {

    if (!req.session.user) {
        return res.redirect("/login?redirect=/live");
    }

    try {

        await endExpiredRooms();

        const rooms = await LiveRoom.find({ status: "live" })
            .sort({ createdAt: -1 })
            .limit(50)
            .populate("hostId", "username")
            .lean();

        res.render("live", {
            rooms: rooms.filter((room) => room.hostId),
            myId: String(req.session.user._id),
            maxParticipants: MAX_PARTICIPANTS,
            maxMinutes: MAX_MINUTES,
            timeAgo
        });

    } catch (error) {

        console.error("Live list error:", error);

        res.status(500).send("Unable to load live classes.");

    }

});


// =====================================================
// START A CLASS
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

        const startedToday = await LiveRoom.countDocuments({
            hostId: userId,
            createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
        });

        if (startedToday >= MAX_CLASSES_PER_DAY) {
            return res.status(429).json({
                error: "You can start up to " + MAX_CLASSES_PER_DAY + " classes a day. Please try again tomorrow."
            });
        }

        const liveNow = await LiveRoom.countDocuments({ status: "live" });

        if (liveNow >= MAX_ROOMS) {
            return res.status(503).json({ error: "Too many classes are live right now. Please try again later." });
        }

        const code = crypto.randomBytes(5).toString("hex");

        let room;

        try {

            room = await LiveRoom.create({
                code,
                title,
                hostId: userId,
                maxParticipants: MAX_PARTICIPANTS,
                expiresAt: new Date(Date.now() + MAX_MINUTES * 60 * 1000)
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
// THE CLASSROOM PAGE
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

        res.render("liveroom", {
            room,
            hostName: room.hostId.username,
            maxSpeakers: MAX_SPEAKERS,
            isHost: String(room.hostId._id) === String(req.session.user._id),
            ended: room.status !== "live" || new Date(room.expiresAt) <= new Date()
        });

    } catch (error) {

        console.error("Classroom page error:", error);

        res.status(500).send("Unable to load this class.");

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

        if (!room || room.status !== "live") {
            return res.status(410).json({ error: "This class has ended." });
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
