import mongoose, { Document, Schema, Types } from 'mongoose';

export type PostVisibility = 'public' | 'private';

export interface IPost extends Document {
  author: Types.ObjectId;
  content: string;
  image?: string;
  visibility: PostVisibility;
  likeCount: number;
  commentCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const postSchema = new Schema<IPost>(
  {
    author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    content: { type: String, required: true, maxlength: 2000, trim: true },
    image: { type: String },
    visibility: { type: String, enum: ['public', 'private'], default: 'public' },
    likeCount: { type: Number, default: 0, min: 0 },
    commentCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false },
);

postSchema.index({ visibility: 1, _id: -1 });
postSchema.index({ author: 1, _id: -1 });

export const Post = mongoose.model<IPost>('Post', postSchema);
