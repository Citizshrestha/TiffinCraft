import { Router } from "express";
import { protect } from "../middleware/authMiddleware.js";
import { referralApplyLimiter } from "../middleware/rateLimiters.js";
import { getMyReferralInfo, applyReferralCode } from "../controllers/referralController.js";

const router = Router();

router.use(protect);

router.get("/my", getMyReferralInfo);
router.post("/apply", referralApplyLimiter, applyReferralCode);

export default router;
