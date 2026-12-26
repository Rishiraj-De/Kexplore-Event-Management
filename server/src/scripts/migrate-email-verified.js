/**
 * One-off migration for proven email addresses. Run it right after the API that reads `emailVerified` is live:
 *  • accounts that use Google get emailVerified: true
 *  • if such an account also has a password, the password is removed and its sessions end: it was chosen before
 *    Google confirmed the address, so it may be a stranger's (the owner signs in with Google)
 *  • password-only accounts give back the tickets they were handed just for having the same email
 * Safe to run more than once.  Usage: node src/scripts/migrate-email-verified.js
 */
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { Registration } from '../models/Registration.js';
import { User } from '../models/User.js';

await connectDB();

const unverified = { emailVerified: { $ne: true } };
const usesGoogle = { ...unverified, googleId: { $exists: true } };
const passwords = await User.updateMany({ ...usesGoogle, passwordHash: { $exists: true } }, { $unset: { passwordHash: 1 }, $inc: { sessionVersion: 1 } });
const verified = await User.updateMany(usesGoogle, { $set: { emailVerified: true } });

// A ticket that is older than the account can't have been booked with it, so it was matched by email.
let released = 0;
for (const { _id, createdAt } of await User.find(unverified).select('createdAt')) {
  const { modifiedCount } = await Registration.updateMany({ user: _id, createdAt: { $lt: createdAt } }, { $unset: { user: 1 } });
  released += modifiedCount;
}

console.info(`emailVerified set on ${verified.modifiedCount} account(s); unproven password removed from ${passwords.modifiedCount}; ${released} ticket(s) released from password-only accounts`);
await mongoose.disconnect();
