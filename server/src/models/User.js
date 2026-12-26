import mongoose from 'mongoose';

const { Schema } = mongoose;

const userSchema = new Schema(
  {
    // A person signs in with Google or with an email + password (same email → same account).
    googleId: { type: String, unique: true, sparse: true },
    passwordHash: { type: String, select: false },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    // True once Google has confirmed the address. Password sign-up does not prove whose address it is.
    emailVerified: { type: Boolean, default: false },
    // Every session carries this number, so raising it signs the account out everywhere.
    sessionVersion: { type: Number, default: 0 },
    name: { type: String, required: true },
    avatar: String,
    bookmarks: [{ type: Schema.Types.ObjectId, ref: 'Event' }],
    lastLoginAt: Date,
  },
  {
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform: (_doc, ret) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.googleId;
        delete ret.passwordHash;
        delete ret.sessionVersion;
        return ret;
      },
    },
  },
);

export const User = mongoose.model('User', userSchema);
