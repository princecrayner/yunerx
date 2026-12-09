require("dotenv").config();

const csvRoutes = require('./routes/csv');
const objectiveRoutes = require("./routes/objective");
const docsRoutes = require("./routes/docs");
const User = require("./models/User");
const pdfRoutes = require("./routes/pdfs");
const liveChat = require("./sockets/liveChat");
const path = require("path");

const Product = require("./models/Product");
const Group = require("./models/Group");
const { productCard } = require("./utils/marketHelpers");

const multer = require("multer");
const cloudinary = require("./config/cloudinary");

const profileUpload = multer({
      storage: multer.memoryStorage()
      });

const GroupMessage = require("./models/GroupMessage");
const { Message, Story } = require("./models/Message");

const http = require("http");
const { Server } = require("socket.io");

const authRoutes = require("./routes/auth");
const chatRoutes = require("./routes/chats");
const marketRoutes = require("./routes/market");
const challengeRoutes = require("./routes/challenge");
const liveRoutes = require("./routes/live");

const session = require("express-session");
const { MongoStore } = require("connect-mongo");

const mongoose = require("mongoose");
const Question = require("./models/Question");
const adminRoutes = require("./routes/admin");
const requireAdmin = require("./middleware/requireAdmin");

const express = require("express");
const bodyParser = require("body-parser");
const fs = require("fs");

const app = express();
app.set("trust proxy", 1);
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 4000;




app.set("view engine", "ejs");
app.use(express.static("public", {
    dotfiles: "allow"
}));


// PDF.js, served from your own server (its worker must come from the same address as the page)
app.use("/vendor/pdfjs", express.static(path.join(__dirname, "node_modules", "pdfjs-dist", "build"), {
    maxAge: "1d",
    setHeaders: (res, filePath) => {

        if (filePath.endsWith(".mjs")) {
            res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        }

    }
}));

app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.json());

const sessionMiddleware = session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,

    store: MongoStore.create({
        mongoUrl: process.env.MONGO_URI,
        collectionName: "sessions"
    }),

    cookie: {
        maxAge: 1000 * 60 * 60 * 24 * 30,
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax"
    }
});

app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);


app.use("/admin", requireAdmin);
app.use("/admin", adminRoutes);
app.use("/docs", docsRoutes);
app.use("/", pdfRoutes);
app.use("/", authRoutes);
// Old video links now lead to the market
app.get(["/videos", "/uploadvideos", "/uploadvideo"], (req, res) => res.redirect("/market"));
app.get(["/watch/:id", "/shorts/:id"], (req, res) => res.redirect("/market"));
app.use("/", challengeRoutes);
app.use("/", chatRoutes);
app.use("/", marketRoutes);
app.use("/", liveRoutes);
chatRoutes.setSocketIO(io);
liveChat.init(io);
app.use('/admin', csvRoutes);
app.use("/objectivequizes", objectiveRoutes);

mongoose.connect(process.env.MONGO_URI)
.then(() => console.log("MongoDB connected"))
.catch(err => console.log(err));


// Load questions
function loadQuestions() {
    return JSON.parse(fs.readFileSync("questions.json"));
}


// home page
app.get("/", (req, res) => {

    res.render("index", {
        user: req.session.user,
    });

});




// SETTINGS PAGE
app.get("/settings", (req, res) => {

    res.render("settings", {

        user: req.session.user,
        error: req.query.error || null,
        success: req.query.success || null

    });

});


// =========================
// UPLOAD PROFILE IMAGE
// =========================

app.post(
    "/upload-profile-picture",
    profileUpload.single("profilePic"),
    async (req, res) => {

        try {

            if (!req.file) {
                return res.status(400).send("Please select a profile picture.");
            }

            if (!req.session.user) {
                return res.status(401).send("You must be logged in to upload a profile picture.");
            }

            // Look up the user's CURRENT image before replacing it,
            // so we know what to delete from Cloudinary afterward
            const existingUser = await User.findById(req.session.user._id);
            const oldImageUrl = existingUser ? existingUser.profileImage : null;

            // Upload the new image to Cloudinary
            const result = await new Promise((resolve, reject) => {

                const stream = cloudinary.uploader.upload_stream(
                    {
                        folder: "yunerx/profile-pictures",
                        resource_type: "image"
                    },
                    (error, result) => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve(result);
                        }
                    }
                );

                stream.end(req.file.buffer);

            });

            // Save the new Cloudinary URL in MongoDB
            await User.findByIdAndUpdate(
                req.session.user._id,
                { profileImage: result.secure_url }
            );

            req.session.user.profileImage = result.secure_url;

            // Now that the new image is safely saved, delete the OLD one
            // from Cloudinary — but only if it was actually a Cloudinary
            // upload, not the default local "/profile.png" image
            if (oldImageUrl && oldImageUrl.includes("res.cloudinary.com")) {

                try {

                    const urlParts = oldImageUrl.split("/");
                    const fileWithExtension = urlParts[urlParts.length - 1];
                    const publicId = "yunerx/profile-pictures/" + fileWithExtension.split(".")[0];

                    await cloudinary.uploader.destroy(publicId, { resource_type: "image" });

                } catch (cleanupError) {

                    console.error("Old profile picture cleanup error:", cleanupError);

                }

            }

            res.redirect("/settings");

        } catch (error) {

            console.error("Profile upload error:", error);

            res.status(500).send("Profile picture upload failed: " + error.message);

        }

    }
);



// =========================
// REMOVE PROFILE IMAGE
// =========================

app.post("/remove-profile-picture", async (req, res) => {

    try {

        if (!req.session.user) {
            return res.status(401).send("You must be logged in.");
        }

        const existingUser = await User.findById(req.session.user._id);
        const oldImageUrl = existingUser ? existingUser.profileImage : null;

        await User.findByIdAndUpdate(
            req.session.user._id,
            { profileImage: "/profile.png" }
        );

        req.session.user.profileImage = "/profile.png";

        // Delete the old image from Cloudinary, if it was actually stored there
        if (oldImageUrl && oldImageUrl.includes("res.cloudinary.com")) {

            try {

                const urlParts = oldImageUrl.split("/");
                const fileWithExtension = urlParts[urlParts.length - 1];
                const publicId = "yunerx/profile-pictures/" + fileWithExtension.split(".")[0];

                await cloudinary.uploader.destroy(publicId, { resource_type: "image" });

            } catch (cleanupError) {

                console.error("Profile picture cleanup error:", cleanupError);

            }

        }

        res.redirect("/settings");

    } catch (error) {

        console.error("Remove profile picture error:", error);

        res.status(500).send("Unable to remove profile picture.");

    }

});


// ABOUT PAGE
app.get("/about", (req, res) => {
    res.render("about");
});

// CONTACT PAGE
app.get("/contact", (req, res) => {
    res.render("contact");
});


// LOGOUT PAGE
app.get("/logout", (req, res) => {
    res.render("logout", {
        user: req.session.user
    });
});

app.get("/download", (req, res) => {
    res.render("download");
});



// THEORY MODE
app.get("/theory", (req, res) => {
    const data = loadQuestions();
    res.render("theory", { theory: data.theory });
});


server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});



app.get("/objective", async (req, res) => {
    const questions = await Question.aggregate([
        { $match: { type: "objective" } },
        { $sample: { size: 1 } }
    ]);

    if (!questions.length) {
        return res.send("No questions available");
    }

    res.render("objective", {
        question: questions[0],
        index: 0,
        total: 1
    });
});



app.get("/objective/category/:name", async (req, res) => {
    const questions = await Question.aggregate([
        { $match: { type: "objective", category: req.params.name } },
        { $sample: { size: 1 } }
    ]);

    if (!questions.length) {
        return res.send("No questions in this category");
    }

    res.render("objective", {
        question: questions[0],
        index: 0,
        total: 1
    });
});



app.get("/quiz/:objectivequizes", async (req, res) => {

    const questions = await Question.find({
        category: req.params.subject
    });

    if (!questions.length) {
        return res.send("No quizes available for this subject");
    }

    res.render("objective", {
        question: questions[0],
        index: 0,
        total: questions.length
    });

});


app.get("/theory/:subject", async (req, res) => {

    const questions = await Question.find({
        category: req.params.subject
    });

    res.render("theory", {
        questions
    });

});


io.on("connection", (socket) => {

    console.log("User Connected");
    
    
   socket.on("joinUser", () => {

    const sessionUser = socket.request.session?.user;

    if (!sessionUser) {
        console.log("Rejected joinUser: no valid session");
        return;
    }

    socket.join(`user:${sessionUser.username}`);

    console.log(
        `${sessionUser.username} joined their private socket room`
    );

});


    socket.on("joinGroup", async (groupId) => {

        try {

            const sessionUser = socket.request.session && socket.request.session.user;

            if (!sessionUser || !mongoose.isValidObjectId(groupId)) {
                return;
            }

            const me = await User.findById(sessionUser._id).select("username banned").lean();

            if (!me || me.banned) {
                return;
            }

            // only members can listen to a group
            const group = await Group.findById(groupId).select("members").lean();

            if (!group || !group.members.includes(me.username)) {
                return;
            }

            socket.join(`group:${groupId}`);

        } catch (error) {

            console.error("Join group error:", error);

        }

    });


    socket.on("groupMessage", async (data) => {

        try {

            const sessionUser = socket.request.session && socket.request.session.user;

            if (!sessionUser || !data || !mongoose.isValidObjectId(data.groupId)) {
                return;
            }

            // The sender comes from the login session, never from the browser
            const me = await User.findById(sessionUser._id).select("username banned").lean();

            if (!me || me.banned) {
                return;
            }

            const text = String(data.message || "").trim().slice(0, 2000);

            if (!text) {
                return;
            }

            // only members can post in a group
            const group = await Group.findById(data.groupId).select("members").lean();

            if (!group || !group.members.includes(me.username)) {
                return;
            }

            const message = new GroupMessage({
                groupId: String(data.groupId),
                sender: me.username,
                message: text,
                date: String(data.date || "").slice(0, 40),
                time: String(data.time || "").slice(0, 40)
            });

            await message.save();

            io.to(`group:${data.groupId}`).emit("receiveGroupMessage", {
                _id: message._id,
                groupId: message.groupId,
                sender: message.sender,
                message: message.message,
                date: message.date,
                time: message.time
            });

        } catch (error) {

            console.error("Group message error:", error);

        }

    });

       socket.on("sendMessage", async (data) => {

        try {

            const sessionUser = socket.request.session && socket.request.session.user;

            if (!sessionUser || !data) {
                return;
            }

            // Who is sending comes from the login session, never from the browser
            const sender = await User.findById(sessionUser._id).select("username banned").lean();

            if (!sender || sender.banned) {
                return;
            }

            const text = String(data.message || "").trim().slice(0, 2000);

            if (!text) {
                return;
            }

            const receiver = await User.findOne({ username: String(data.receiver || "") })
                .select("username")
                .lean();

            // no messages to people who do not exist, or to yourself
            if (!receiver || String(receiver._id) === String(sender._id)) {
                return;
            }

            // An attached item must belong to one of the two people in this chat
            let product = null;

            if (data.product && mongoose.isValidObjectId(data.product)) {

                const found = await Product.findById(data.product)
                    .select("title price images status sellerId")
                    .lean();

                if (
                    found &&
                    found.status !== "suspended" &&
                    [String(sender._id), String(receiver._id)].includes(String(found.sellerId))
                ) {
                    product = found;
                }

            }

            const message = new Message({
                sender: sender.username,
                receiver: receiver.username,
                message: text,
                product: product ? product._id : null,
                seen: false,
                date: String(data.date || "").slice(0, 40),
                time: String(data.time || "").slice(0, 40)
            });

            await message.save();

            const messageData = {
                _id: message._id,
                sender: message.sender,
                receiver: message.receiver,
                message: message.message,
                product: message.product,
                productCard: productCard(product),
                seen: message.seen,
                date: message.date,
                time: message.time
            };

            // Send to the receiver, and back to the sender
            io.to(`user:${receiver.username}`).emit("receivePrivateMessage", messageData);
            io.to(`user:${sender.username}`).emit("receivePrivateMessage", messageData);

        } catch (error) {

            console.error("Send message error:", error);

        }

    });
    
 });  



// CONFIRM LOGOUT
app.get("/confirmlogout", (req, res) => {

    req.session.destroy(() => {

        res.render("goodbye");

    });

});
