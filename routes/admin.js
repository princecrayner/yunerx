const express = require("express");
const router = express.Router();

const mongoose = require("mongoose");
const User = require("../models/User");
const Product = require("../models/Product");
const Favorite = require("../models/Favorite");
const Report = require("../models/Report");
const helpers = require("../utils/marketHelpers");


const Question = require("../models/Question");
const PDF = require("../models/PDF");

const ObjectivePDF = require("../models/ObjectivePDF");
const upload = require("../middleware/upload");

const cloudinary = require("../config/cloudinary");





// =====================================================
// ADMIN PAGE
// =====================================================
router.get("/", async (req, res) => {

    try {

        const pdfs = await PDF.find().sort({
            uploadedAt: -1
        });


        const objectivePDFs = await ObjectivePDF.find().sort({
            uploadedAt: -1
        });
        
        
        const quizzes = await Question.aggregate([
            { $match: { type: { $in: ["objective", "fill"] } } },
            {
                $group: {
                    _id: { subject: "$subject", quiz: "$quiz", type: "$type" },
                    questionCount: { $sum: 1 }
                }
            },
            {
                $project: {
                    _id: 0,
                    subject: "$_id.subject",
                    quiz: "$_id.quiz",
                    type: "$_id.type",
                    questionCount: 1
                }
            },
            { $sort: { subject: 1, quiz: 1, type: 1 } }
        ]);
        
        

        const openReports = await Report.countDocuments({ status: "open" });

        //Shows csv upload error and success message
        const csvUploadNotice = req.session.csvUploadNotice || null;

        // Clear the message after reading it
        delete req.session.csvUploadNotice;

        res.render("admin", {

          pdfs,
          objectivePDFs,
          quizzes,
          openReports,
          csvUploadNotice

        });

    } catch (err) {

        console.error(err);

        res.status(500).send(
            "Error loading admin dashboard."
        );

    }

});



// =====================================================
// UPLOAD OBJECTIVE PAST QUESTION PDF
// =====================================================

router.post(
    "/upload-objective-pdf",
    upload.single("pdf"),
    async (req, res) => {

        try {

            if (!req.file) {
                return res.status(400).send(
                    "❌ Please select an Objective PDF."
                );
            }

            const objectivePDF = new ObjectivePDF({

                subject: req.body.subject,

                semester: req.body.semester,

                pdfUrl: req.file.path,

                cloudinaryId: req.file.filename

            });

            await objectivePDF.save();

            res.redirect("/admin?done=objective-uploaded#lib-objective");

        } catch (err) {

            console.error(
                "Objective PDF upload error:",
                err
            );

            res.status(500).send(
                "Failed to upload Objective PDF: " +
                err.message
            );

        }

    }
);



// =====================================================
// EDIT OBJECTIVE PAST QUESTION PAGE
// =====================================================

router.get(
    "/edit-objective-pdf/:id",
    async (req, res) => {

        try {

            const pdf = await ObjectivePDF.findById(
                req.params.id
            );

            if (!pdf) {
                return res.status(404).send(
                    "Objective PDF not found."
                );
            }

            res.render("editobjectivepdf", {
                pdf
            });

        } catch (err) {

            console.error(err);

            res.status(500).send(
                "Error loading Objective PDF."
            );

        }

    }
);


// =====================================================
// UPDATE OBJECTIVE PAST QUESTION
// =====================================================

router.post(
    "/edit-objective-pdf/:id",
    async (req, res) => {

        try {

            const {
                subject,
                semester
            } = req.body;

            await ObjectivePDF.findByIdAndUpdate(
                req.params.id,
                {
                    subject,
                    semester
                }
            );

            res.redirect("/admin?done=objective-updated#lib-objective");

        } catch (err) {

            console.error(err);

            res.status(500).send(
                "Error updating Objective PDF."
            );

        }

    }
);






// =====================================================
// DELETE OBJECTIVE PAST QUESTION
// =====================================================

router.post("/delete-objective-pdf/:id",
    async (req, res) => {

        try {

            const pdf = await ObjectivePDF.findById(
                req.params.id
            );

            if (!pdf) {
                return res.status(404).send(
                    "Objective PDF not found."
                );
            }

            // Delete file from Cloudinary
            if (pdf.cloudinaryId) {

                await cloudinary.uploader.destroy(
                    pdf.cloudinaryId,
                    {
                        resource_type: "raw"
                    }
                );

            }

            // Delete database record
            await ObjectivePDF.findByIdAndDelete(
                req.params.id
            );

              res.redirect("/admin?done=objective-deleted#lib-objective");

        } catch (err) {

            console.error(err);

            res.status(500).send(
                "Error deleting Objective PDF."
            );

        }

    }
);



// =====================================================
// UPLOAD THEORY PAST QUESTION PDF
// =====================================================

router.post(
    "/upload-pdf",
    upload.single("pdf"),
    async (req, res) => {

        try {

            console.log("===== THEORY PDF UPLOAD START =====");

            console.log("BODY:", req.body);
            console.log("FILE:", req.file);

            if (!req.file) {
                console.log("NO FILE RECEIVED");

                return res.status(400).send(
                    "❌ No PDF file received."
                );
            }

            const newPDF = new PDF({

                title: req.body.title,

                subject: req.body.subject,

                level: req.body.level,

                semester: req.body.semester,

                category: req.body.category,

                pdfUrl: req.file.path,

                cloudinaryId: req.file.filename

            });

            await newPDF.save();

            console.log("MongoDB PDF saved successfully.");

            console.log("Cloudinary URL:", req.file.path);
            console.log("Cloudinary ID:", req.file.filename);

            console.log("===== THEORY PDF UPLOAD SUCCESS =====");

            res.redirect("/admin?done=theory-uploaded#lib-theory");

        } catch (error) {

            console.error("===== THEORY PDF UPLOAD ERROR =====");

            console.error(error);

            console.error("Message:", error.message);

            console.error("Stack:", error.stack);

            console.error("====================================");

            res.status(500).send(
                "❌ Theory PDF upload failed: " +
                error.message
            );

        }

    }
);
           





// =====================================================
// DELETE THEORY PAST QUESTION
// =====================================================

router.post("/delete-pdf/:id",
    async (req, res) => {

        try {

            const pdf =
                await PDF.findById(
                    req.params.id
                );

            if (!pdf) {

                return res.status(404).send(
                    "Theory past question not found."
                );

            }


            // Delete PDF from Cloudinary
            if (pdf.cloudinaryId) {

                await cloudinary.uploader.destroy(
                    pdf.cloudinaryId,
                    {
                        resource_type: "raw"
                    }
                );

            }


            // Delete MongoDB record
            await PDF.findByIdAndDelete(
                req.params.id
            );


            res.redirect("/admin?done=theory-deleted#lib-theory");

        } catch (error) {

            console.error(
                "Delete theory PDF error:",
                error
            );

            res.status(500).send(
                "Unable to delete theory past question."
            );

        }

    }
);


// =====================================================
// EDIT THEORY PAST QUESTION - PAGE
// =====================================================

router.get(
    "/edit-pdf/:id",
    async (req, res) => {

        try {

            const pdf =
                await PDF.findById(
                    req.params.id
                );


            if (!pdf) {

                return res.status(404).send(
                    "Theory past question not found."
                );

            }


            res.render(
                "editpdf",
                {
                    pdf
                }
            );

        } catch (error) {

            console.error(
                "Load edit theory PDF error:",
                error
            );

            res.status(500).send(
                "Unable to load edit page."
            );

        }

    }
);


// =====================================================
// EDIT THEORY PAST QUESTION - SAVE
// =====================================================

router.post(
    "/edit-pdf/:id",
    async (req, res) => {

        try {

            await PDF.findByIdAndUpdate(
                req.params.id,
                {

                    title: req.body.title,

                    subject: req.body.subject,

                    level: req.body.level,

                    semester: req.body.semester,

                    category: req.body.category

                }
            );


            res.redirect("/admin?done=theory-updated#lib-theory");

        } catch (error) {

            console.error(
                "Edit theory PDF error:",
                error
            );

            res.status(500).send(
                "Unable to update theory past question."
            );

        }

    }
);


router.get("/questions", async (req, res) => {

    try {

        const questions = await Question.find();

        console.log("QUESTIONS IN DATABASE:");
        console.log(questions);

        res.json(questions);

    } catch (error) {

        console.error(error);

        res.status(500).send(
            "Error loading questions"
        );

    }

});
     
     
     
// =====================================================
// DELETE ONE CSV QUIZ
// =====================================================

router.post("/delete-quiz", async (req, res) => {

    try {

        const subject = String(req.body.subject || "");
        const quiz = String(req.body.quiz || "");
        const type = req.body.type === "fill" ? "fill" : "objective";

        if (!subject || !quiz) {
            return res.status(400).send("Missing quiz information.");
        }

        // only this specific quiz
        const result = await Question.deleteMany({ type, subject, quiz });

        console.log(`Deleted quiz "${quiz}" (${type}) - ${result.deletedCount} questions`);

        res.redirect("/admin?done=quiz-deleted#lib-quizzes");

    } catch (error) {

        console.error("Delete quiz error:", error);

        res.status(500).send("Unable to delete quiz.");

    }

});



// =====================================================
// REPORTED LISTINGS
// =====================================================

router.get("/reports", async (req, res) => {

    try {

        // one entry per reported listing, most reported first
        const groups = await Report.aggregate([
            { $match: { status: "open" } },
            { $group: {
                _id: "$productId",
                sellerId: String(g.sellerId),
                sellerId: { $first: "$sellerId" },
                count: { $sum: 1 },
                latest: { $max: "$createdAt" },
                items: { $push: { reason: "$reason", details: "$details", at: "$createdAt" } }
            } },
            { $sort: { count: -1, latest: -1 } },
            { $limit: 100 }
        ]);

        const sellerIds = groups.map((g) => g.sellerId);

        const [products, sellers, sellerTotals] = await Promise.all([

            Product.find({ _id: { $in: groups.map((g) => g._id) } }).lean(),

            User.find({ _id: { $in: sellerIds } }).select("username").lean(),

            // how many open reports each of these sellers has across all their listings
            Report.aggregate([
                { $match: { status: "open", sellerId: { $in: sellerIds } } },
                { $group: { _id: "$sellerId", total: { $sum: 1 } } }
            ])

        ]);

        const productById = new Map(products.map((p) => [String(p._id), p]));
        const sellerById = new Map(sellers.map((u) => [String(u._id), u.username]));
        const totalBySeller = new Map(sellerTotals.map((t) => [String(t._id), t.total]));

        const reports = groups.map((g) => {

            const tally = {};

            g.items.forEach((item) => {
                tally[item.reason] = (tally[item.reason] || 0) + 1;
            });

            return {
                productId: String(g._id),
                product: productById.get(String(g._id)) || null,
                sellerName: sellerById.get(String(g.sellerId)) || "Deleted user",
                sellerTotal: totalBySeller.get(String(g.sellerId)) || 0,
                count: g.count,
                latest: g.latest,
                reasons: Object.entries(tally).sort((a, b) => b[1] - a[1]),
                notes: g.items
                    .filter((item) => item.details)
                    .sort((a, b) => new Date(b.at) - new Date(a.at))
                    .slice(0, 5)
            };

        });

        const suspended = await User.find({ banned: true })
            .select("username bannedAt bannedReason")
            .sort({ bannedAt: -1 })
            .limit(100)
            .lean();

        res.render("adminreports", { reports, suspended, ...helpers });

    } catch (error) {

        console.error("Admin reports error:", error);

        res.status(500).send("Unable to load reports.");

    }

});


// Keep the listing up and close its reports
router.post("/reports/:productId/dismiss", async (req, res) => {

    try {

        if (!mongoose.isValidObjectId(req.params.productId)) {
            return res.status(400).json({ message: "Invalid request." });
        }

        await Report.updateMany(
            { productId: req.params.productId, status: "open" },
            { status: "reviewed" }
        );

        res.json({ success: true });

    } catch (error) {

        console.error("Dismiss report error:", error);

        res.status(500).json({ message: "Something went wrong." });

    }

});


// Delete the listing (and its photos) and close its reports
router.post("/reports/:productId/remove", async (req, res) => {

    try {

        const id = req.params.productId;

        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({ message: "Invalid request." });
        }

        const product = await Product.findById(id);

        if (product) {

            await Promise.all((product.images || []).map((image) =>
                cloudinary.uploader
                    .destroy(image.publicId, { resource_type: "image" })
                    .catch((error) => console.error("Image delete error:", error.message))
            ));

            await Favorite.deleteMany({ productId: product._id });

            await product.deleteOne();

        }

        await Report.updateMany({ productId: id, status: "open" }, { status: "reviewed" });

        res.json({ success: true });

    } catch (error) {

        console.error("Remove reported listing error:", error);

        res.status(500).json({ message: "Something went wrong." });

    }

});



// =====================================================
// SUSPEND / UNSUSPEND A USER
// =====================================================

router.post("/users/:userId/suspend", async (req, res) => {

    try {

        const id = req.params.userId;

        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({ message: "Invalid request." });
        }

        if (String(id) === String(req.session.user._id)) {
            return res.status(400).json({ message: "You cannot suspend yourself." });
        }

        const target = await User.findById(id).select("isAdmin").lean();

        if (!target) {
            return res.status(404).json({ message: "User not found." });
        }

        if (target.isAdmin) {
            return res.status(400).json({ message: "Admins cannot be suspended." });
        }

        const reason = String(req.body.reason || "").trim().slice(0, 200);

        await User.updateOne({ _id: id }, { banned: true, bannedAt: new Date(), bannedReason: reason });

        // hide everything they are selling
        await Product.updateMany({ sellerId: id, status: "available" }, { status: "suspended" });

        // their open reports are dealt with
        await Report.updateMany({ sellerId: id, status: "open" }, { status: "reviewed" });

        // log them out everywhere
        await mongoose.connection.db.collection("sessions").deleteMany({
            session: { $regex: String(id) }
        });

        res.json({ success: true });

    } catch (error) {

        console.error("Suspend user error:", error);

        res.status(500).json({ message: "Something went wrong." });

    }

});


router.post("/users/:userId/unsuspend", async (req, res) => {

    try {

        const id = req.params.userId;

        if (!mongoose.isValidObjectId(id)) {
            return res.status(400).json({ message: "Invalid request." });
        }

        await User.updateOne({ _id: id }, { banned: false, bannedAt: null, bannedReason: "" });

        // their hidden listings come back
        await Product.updateMany({ sellerId: id, status: "suspended" }, { status: "available" });

        res.json({ success: true });

    } catch (error) {

        console.error("Unsuspend user error:", error);

        res.status(500).json({ message: "Something went wrong." });

    }

});


module.exports = router;
