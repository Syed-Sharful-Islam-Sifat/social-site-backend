import { Router } from 'express';
import * as CommentController from '../../controllers/comment.controller';
import { toggleLike, getLikes } from '../../controllers/like.controller';
import { validate } from '../../middleware/validate.middleware';
import { requireAuth } from '../../middleware/auth.middleware';
import { createCommentRateLimit } from '../../middleware/rateLimit.middleware';
import { createCommentSchema } from '../../schemas/comment.schema';

const router = Router();

// Comment actions
router.delete('/:id', requireAuth, CommentController.deleteComment);

// Likes on comments
router.post('/:id/like', requireAuth, toggleLike('comment'));
router.get('/:id/likes', getLikes('comment'));

// Replies
router.get('/:id/replies', CommentController.getReplies);
router.post('/:id/replies', requireAuth, createCommentRateLimit, validate(createCommentSchema), CommentController.createReply);

export default router;
