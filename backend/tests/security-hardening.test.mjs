import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { signFields, verifyEsewaSignature } from "../utils/esewaSignature.js";
import {
    sanitizeFolderName,
    parseCloudinaryAssetUrl,
    isOwnedCloudinaryAsset,
    validateBufferMagicBytes
} from "../services/uploadService.js";
import { computePasswordFingerprint, generateToken } from "../utils/jwt.js";

test("verifyEsewaSignature enforces required signed fields and rejects unsigned status tampering", () => {
    const secret = "test-esewa-secret";
    const required = ["status", "total_amount", "transaction_uuid", "product_code"];

    const fullPayload = {
        transaction_code: "000ABC",
        status: "COMPLETE",
        total_amount: "250.00",
        transaction_uuid: "tc-epay-42-12345",
        product_code: "EPAYTEST"
    };
    const validSignedNames = "transaction_code,status,total_amount,transaction_uuid,product_code";
    const validSig = signFields(fullPayload, validSignedNames, secret);

    assert.equal(
        verifyEsewaSignature(fullPayload, validSignedNames, validSig, secret, required),
        true
    );

    // Attack: sign only transaction_uuid while forging unsigned status=COMPLETE
    const partialNames = "transaction_uuid";
    const partialSig = signFields(fullPayload, partialNames, secret);
    assert.equal(
        verifyEsewaSignature(fullPayload, partialNames, partialSig, secret, required),
        false
    );

    // Attack: duplicate or missing field value
    assert.equal(
        verifyEsewaSignature(
            { ...fullPayload, total_amount: undefined },
            validSignedNames,
            validSig,
            secret,
            required
        ),
        false
    );
});

test("Cloudinary URL parser and ownership helper block SSRF hosts, path traversal, and cross-user folders", () => {
    process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud";

    // Valid owned screenshot URL
    const validUrl =
        "https://res.cloudinary.com/demo-cloud/image/upload/v1700000000/tiffincraft/documents/7/commission_payment/12/proof_1.jpg";
    assert.equal(
        isOwnedCloudinaryAsset(validUrl, ["tiffincraft/documents/7/commission_payment/12"]),
        true
    );

    // Cross-user asset deletion attempt (Cook 7 referencing Cook 8's meal image)
    const otherUserMeal =
        "https://res.cloudinary.com/demo-cloud/image/upload/v1700000000/tiffincraft/meals/8/dish.jpg";
    assert.equal(
        isOwnedCloudinaryAsset(otherUserMeal, ["tiffincraft/meals/7"]),
        false
    );

    // SSRF attempt against internal metadata IP
    assert.equal(
        parseCloudinaryAssetUrl("http://169.254.169.254/latest/meta-data/"),
        null
    );

    // Wrong Cloudinary cloud name
    assert.equal(
        parseCloudinaryAssetUrl(
            "https://res.cloudinary.com/attacker-cloud/image/upload/v1/tiffincraft/meals/7/a.jpg"
        ),
        null
    );

    // Path traversal attempt inside URL
    assert.equal(
        parseCloudinaryAssetUrl(
            "https://res.cloudinary.com/demo-cloud/image/upload/v1/tiffincraft/meals/7/../../meals/8/a.jpg"
        ),
        null
    );

    // Folder sanitizer strips dots so '..' is impossible
    assert.equal(sanitizeFolderName(".."), "unknown");
    assert.equal(sanitizeFolderName("../admin/Platform"), "admin_platform");
});

test("validateBufferMagicBytes accepts real images/videos and rejects HTML/SVG/text disguised as JPEG", () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const mp4Header = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const htmlPayload = Buffer.from("<html><script>alert(1)</script></html>");

    assert.equal(validateBufferMagicBytes(pngHeader), true);
    assert.equal(validateBufferMagicBytes(jpegHeader), true);
    assert.equal(validateBufferMagicBytes(mp4Header, { allowVideo: false }), false);
    assert.equal(validateBufferMagicBytes(mp4Header, { allowVideo: true }), true);
    assert.equal(validateBufferMagicBytes(htmlPayload, { allowVideo: true }), false);
});

test("JWT password fingerprint changes immediately when password_hash changes", () => {
    process.env.JWT_SECRET = "test-jwt-secret-key";
    const oldHash = "$2b$10$oldPasswordHashValue12345678901234567890123456";
    const newHash = "$2b$10$newPasswordHashValue99999999999999999999999999";

    const token = generateToken(15, "customer", oldHash);
    const payloadPart = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));

    assert.equal(payloadPart.pwd_fp, computePasswordFingerprint(oldHash));
    assert.notEqual(payloadPart.pwd_fp, computePasswordFingerprint(newHash));
    assert.equal(typeof crypto.randomInt(100000, 1000000), "number");
});
