import { Router } from 'express';
import * as CommentController from '../../controllers/comment.controller';
import { toggleLike, getLikes } from '../../controllers/like.controller';
import { requireAuth } from '../../middleware/auth.middleware';

const router = Router();

// Reply CRUD — replies are comments with parentId set
// Mounted at /api/v1, so paths here are /replies/:id
router.delete('/replies/:id', requireAuth, CommentController.deleteReply);

// Likes on replies (reply IDs are comment IDs under the hood)
router.post('/replies/:id/like', requireAuth, toggleLike('comment'));
router.get('/replies/:id/likes', getLikes('comment'));

export default router;
