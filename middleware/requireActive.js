const User = require("../models/User");

module.exports = async function requireActive(req, res, next) {

    try {

        if (!req.session.user) {
            return res.status(401).json({ loginRequired: true });
        }

        const user = await User.findById(req.session.user._id).select("banned").lean();

        // the account was deleted
        if (!user) {
            return req.session.destroy(() => res.status(401).json({ loginRequired: true }));
        }

        if (user.banned) {
            return req.session.destroy(() => {
                res.status(403).json({ error: "This account has been suspended." });
            });
        }

        next();

    } catch (error) {

        console.error("Active check error:", error);

        res.status(500).json({ error: "Something went wrong." });

    }

};
