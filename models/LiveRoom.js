const mongoose = require("mongoose");

const LiveRoomSchema = new mongoose.Schema({

    // used in the link and as the LiveKit room name
    code: { type: String, required: true, unique: true },

    title: { type: String, required: true, trim: true, maxlength: 80 },

    // the host's permanent id (a rename can never detach a class)
    hostId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },

    status: { type: String, enum: ["live", "ended"], default: "live" },

    maxParticipants: { type: Number, required: true },

    // the class closes by itself at this time
    expiresAt: { type: Date, required: true },
    
    // students the host removed (they cannot come back into this class)
    removed: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],

    endedAt: { type: Date, default: null }

}, { timestamps: true });

// one live class per host at a time, enforced by the database
LiveRoomSchema.index(
    { hostId: 1 },
    { unique: true, partialFilterExpression: { status: "live" } }
);

LiveRoomSchema.index({ status: 1, createdAt: -1 });

// finished classes are deleted after a week (keeps the free database small)
LiveRoomSchema.index({ endedAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

module.exports = mongoose.model("LiveRoom", LiveRoomSchema);
