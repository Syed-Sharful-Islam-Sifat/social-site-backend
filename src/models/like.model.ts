import mongoose, { Document, Schema, Types } from 'mongoose';

export type LikeTargetType = 'post' | 'comment';

export interface ILike extends Document {
  userId: Types.ObjectId;
  targetId: Types.ObjectId;
  targetType: LikeTargetType;
  createdAt: Date;
}

const likeSchema = new Schema<ILike>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    targetType: { type: String, enum: ['post', 'comment'], required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

// Prevent duplicate likes — one user, one like per target
likeSchema.index({ userId: 1, targetId: 1, targetType: 1 }, { unique: true });
// Fetch all likers for a target
likeSchema.index({ targetId: 1, targetType: 1 });

export const Like = mongoose.model<ILike>('Like', likeSchema);
