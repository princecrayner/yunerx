const mongoose = require("mongoose");

const UserSchema = new mongoose.Schema({

    username: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        minLength: 4,
        maxLength: 20
    },

    email: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        lowercase: true
    },

    phone: {
        type: String,
        required: true,
        unique: true,
        trim: true
    },

       password: {
        type: String,
        required: true
    },
    
       level: {
        type: String,
        default: ""
    },
    
    profileImage: {
        type: String,
        default: "/profile.png"
    },
    
        hiddenStoryFrom: {
        type: [String],
        default: []
    },

    mutedStoryUsers: {
        type: [String],
        default: []
    },
    
        usernameChanges: {
        type: [Date],
        default: []
    },

    emailChanges: {
        type: [Date],
        default: []
    },

    phoneChanges: {
        type: [Date],
        default: []
    },

    passwordChanges: {
        type: [Date],
        default: []
    },
    
        banned: {
        type: Boolean,
        default: false
    },

    bannedAt: {
        type: Date,
        default: null
    },

    // a note for admins only
    bannedReason: {
        type: String,
        default: ""
    },
    
    isAdmin: {
        type: Boolean,
        default: false
    }

});

module.exports = mongoose.model("User", UserSchema);
