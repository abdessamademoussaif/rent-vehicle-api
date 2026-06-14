const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const asyncHandler = require("express-async-handler");
const ApiError = require("../utils/apiError");
const sendEmail = require("../utils/sendEmail");
const createToken = require("../utils/createToken");
const User = require("../models/userModel");

// Cookie options
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict",
  maxAge: process.env.JWT_COOKIE_EXPIRES_IN * 24 * 60 * 60 * 1000, // e.g. 7 days
};

// Helper to send token as cookie
const sendTokenCookie = (res, token) => {
  res.cookie("jwt", token, cookieOptions);
};

// Export for use by other modules (e.g., Google auth)
exports.sendTokenCookie = sendTokenCookie;

// @desc    Signup
exports.signup = asyncHandler(async (req, res, next) => {
  
  const user = await User.create({
    name: req.body.name,
    email: req.body.email,
    password: req.body.password,
  });

  const token = createToken(user._id);
  sendTokenCookie(res, token);

  res.status(201).json({ data: user });
});

// @desc    Login
exports.login = asyncHandler(async (req, res, next) => {
  const user = await User.findOne({ email: req.body.email });

  if (!user || !(await bcrypt.compare(req.body.password, user.password))) {
    return next(new ApiError("Incorrect email or password", 401));
  }

  const token = createToken(user._id);
  sendTokenCookie(res, token);

  delete user._doc.password;
  res.status(200).json({ data: user });
});

// @desc    Logout  ← NEW: clears the cookie
exports.logout = asyncHandler(async (req, res, next) => {
  res.cookie("jwt", "", { ...cookieOptions, maxAge: 1 }); // expire immediately
  res.status(200).json({ status: "Success", message: "Logged out successfully" });
});

exports.protect = asyncHandler(async (req, res, next) => {

  
  const token = req.cookies.jwt;

  if (!token) {
    return next(
      new ApiError("You are not logged in. Please login to access this route.", 401)
    );
  }

  const decoded = jwt.verify(token, process.env.JWT_SECRET);

  const currentUser = await User.findById(decoded.userId);
  if (!currentUser) {
    return next(
      new ApiError("The user belonging to this token no longer exists.", 401)
    );
  }

  if (currentUser.passwordChangedAt) {
    const passChangedTimestamp = parseInt(
      currentUser.passwordChangedAt.getTime() / 1000,
      10
    );
    if (passChangedTimestamp > decoded.iat) {
      return next(
        new ApiError("Password was recently changed. Please login again.", 401)
      );
    }
  }

  req.user = currentUser;
  next();
});

// @desc    Authorization (User Permissions)
exports.allowedTo = (...roles) =>
  asyncHandler(async (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return next(new ApiError("You are not allowed to access this route", 403));
    }
    next();
  });

// @desc    Forgot Password
exports.forgotPassword = asyncHandler(async (req, res, next) => {
  const user = await User.findOne({ email: req.body.email });
  if (!user) {
    return next(new ApiError(`There is no user with email ${req.body.email}`, 404));
  }

  const resetCode = Math.floor(100000 + Math.random() * 900000).toString();
  const hashedResetCode = crypto.createHash("sha256").update(resetCode).digest("hex");

  user.passwordResetCode = hashedResetCode;
  user.passwordResetExpires = Date.now() + 10 * 60 * 1000;
  user.passwordResetVerified = false;
  await user.save();

  const message = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>Verification Code</title>
</head>
<body style="margin: 0; padding: 0; font-family: Arial, sans-serif; background-color: #f8f8f8;">
  <table align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: auto; background-color: #ffffff; padding: 40px 20px;">
    <tr>
      <td align="left">
        <img src="https://res.cloudinary.com/dsk3xnvyc/image/upload/v1745161490/easytrans_2_lrvfrb.png" alt="EASYTRANS Logo" width="90"">
      </td>
      <td align="right">
        <a href="#" style="margin: 0 8px; text-decoration: none;"><img src="https://img.icons8.com/ios-glyphs/30/facebook.png" alt="Facebook" width="20"></a>
        <a href="#" style="margin: 0 8px; text-decoration: none;"><img src="https://img.icons8.com/ios-glyphs/30/twitter.png" alt="Twitter" width="20"></a>
        <a href="#" style="margin: 0 8px; text-decoration: none;"><img src="https://img.icons8.com/ios-glyphs/30/mac-os.png" alt="Apple" width="20"></a>
      </td>
    </tr>
    <tr>
      <td colspan="2" style="padding-top: 30px;">
        <p style="font-size: 16px; color: #333;">Hi ${user.name},</p>
        <p style="font-size: 16px; color: #333;">This is your one time verification code.</p>
        <div style="margin: 30px 0; padding: 20px; background-color: #f2f2f2; text-align: center; border-radius: 8px;">
          <span style="font-size: 36px; letter-spacing: 12px; font-weight: bold; color: #333;">${resetCode}</span>
        </div>
        <p style="font-size: 14px; color: #666;">
          This code is only active for the <span style="font-weight:bold">next 10 minutes</span>. Once the code expires you will have to resubmit a request for a code.
        </p>
      </td>
    </tr>
    <tr>
      <td colspan="2" align="center" style="padding-top: 40px;">
        <img src="https://res.cloudinary.com/dsk3xnvyc/image/upload/v1745161232/vite_zc7ank.png" alt="EASYTRANS Footer Logo" width="70" ">
      </td>
    </tr>
  </table>
</body>
</html>
`;

  try {
    await sendEmail({
      email: user.email,
      subject: "Your password reset code (valid for 10 min)",
      message,
    });
  } catch (err) {
    user.passwordResetCode = undefined;
    user.passwordResetExpires = undefined;
    user.passwordResetVerified = undefined;
    await user.save();
    return next(new ApiError("There was an error sending the email", 500));
  }

  res.status(200).json({ status: "Success", message: "Reset code sent to email" });
});

// @desc    Verify Reset Code
exports.verifyPassResetCode = asyncHandler(async (req, res, next) => {
  const hashedResetCode = crypto
    .createHash("sha256")
    .update(req.body.resetCode)
    .digest("hex");

  const user = await User.findOne({
    passwordResetCode: hashedResetCode,
    passwordResetExpires: { $gt: Date.now() },
  });

  if (!user) {
    return next(new ApiError("Reset code invalid or expired", 400));
  }

  user.passwordResetVerified = true;
  await user.save();

  res.status(200).json({ status: "Success" });
});

// @desc    Reset Password
exports.resetPassword = asyncHandler(async (req, res, next) => {
  const user = await User.findOne({ email: req.body.email });
  if (!user) {
    return next(new ApiError(`There is no user with email ${req.body.email}`, 404));
  }

  if (!user.passwordResetVerified) {
    return next(new ApiError("Reset code not verified", 400));
  }

  user.password = req.body.newPassword;
  user.passwordResetCode = undefined;
  user.passwordResetExpires = undefined;
  user.passwordResetVerified = undefined;
  await user.save();

  const token = createToken(user._id);
  sendTokenCookie(res, token);          // ← cookie instead of body

  res.status(200).json({ data: user });
});