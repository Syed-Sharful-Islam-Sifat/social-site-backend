# BuddyScript Backend — Technical Documentation

## Table of Contents

1. [Tech Stack](#1-tech-stack)
2. [Project Structure](#2-project-structure)
3. [Request Lifecycle — Every Layer a Request Passes Through](#3-request-lifecycle)
4. [API Design](#4-api-design)
5. [Database & Model Design](#5-database--model-design)
6. [Authentication & Authorization](#6-authentication--authorization)
7. [Security Decisions](#7-security-decisions)
8. [Performance Decisions](#8-performance-decisions)
9. [Error Handling & Logging](#9-error-handling--logging)
10. [Image Upload](#10-image-upload)
11. [Cascade Deletes](#11-cascade-deletes)

---

## 1. Tech Stack

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js + Express | Lightweight, explicit, no framework magic — every layer is visible code |
| Language | TypeScript | Compile-time type safety; a broken service signature breaks the controller at build time, not in production |
| Database | MongoDB Atlas | Document model maps naturally to social data; horizontal scaling (sharding) is well-defined |
| ODM | Mongoose | Schema enforcement, virtuals, population, and index management in one library |
| Auth | JWT + httpOnly Cookie | Stateless, scalable; httpOnly blocks XSS token theft entirely |
| Password | bcrypt (cost 12) | Industry standard for password hashing; makes brute-force computationally infeasible |
| Validation | Zod v3 | Schema-first validation with TypeScript inference; single source of truth for input shape and type |
| Images | Multer + Cloudinary | Server never touches disk; Cloudinary handles CDN, optimization, and delivery |
| Logging | pino + pino-pretty | Fastest Node.js logger; structured JSON in production, human-readable in dev |

---

## 2. Project Structure

```
src/
├── app.ts                  # Express app setup — middleware stack, routes
├── server.ts               # Process entry point — DB connect, server listen
├── lib/                    # Pure utilities with no business logic
│   ├── cloudinary.ts       # Cloudinary SDK config + upload helper
│   ├── cookies.ts          # Cookie set/clear helpers
│   ├── errors.ts           # ApiError class
│   ├── jwt.ts              # Token sign/verify
│   ├── logger.ts           # pino instance
│   ├── mongodb.ts          # Mongoose connect
│   └── multer.ts           # File upload config
├── middleware/             # Express middleware — runs between request and controller
│   ├── auth.middleware.ts  # requireAuth — verifies JWT, loads user
│   ├── error.middleware.ts # Global error handler
│   ├── rateLimit.middleware.ts
│   └── validate.middleware.ts # Zod schema validation
├── models/                 # Mongoose schemas + indexes
├── routes/v1/              # Route definitions — HTTP method + path + middleware chain
├── controllers/            # Thin HTTP layer — reads req, calls service, writes res
├── services/               # All business logic — database queries, rules, transforms
├── schemas/                # Zod schemas — input validation and TypeScript types
└── types/                  # Global TypeScript augmentations (express.d.ts)
```

**Why this separation matters:**
- `lib/` has no knowledge of Express — it can be tested or reused without HTTP context
- `services/` has no knowledge of HTTP — they throw `ApiError`, never touch `req` or `res`
- `controllers/` are intentionally thin: read from `req`, call service, write to `res`, pass errors to `next`
- This means business logic is testable without spinning up an HTTP server

---

## 3. Request Lifecycle

Every request passes through several layers before a response is sent. Here is the exact order for a typical authenticated request like `POST /api/v1/posts`.

```
Client
  │
  ▼
[1] Request Logging Middleware          (app.ts)
  │  Starts a timer. Attaches a "finish" listener to res.
  │  When the response eventually closes, logs: METHOD /path {status, ms, error?}
  │
  ▼
[2] helmet()                            (app.ts)
  │  Sets 11 security HTTP response headers automatically:
  │  X-Frame-Options, X-Content-Type-Options, Content-Security-Policy, etc.
  │
  ▼
[3] cors()                              (app.ts)
  │  Checks the Origin header against FRONTEND_URL env var.
  │  Rejects cross-origin requests from unknown origins.
  │  Sets Access-Control-Allow-Credentials: true so cookies travel cross-origin.
  │
  ▼
[4] express.json()                      (app.ts)
  │  Parses the raw request body into req.body as a JavaScript object.
  │  Rejects bodies over 1MB with 413.
  │
  ▼
[5] cookieParser()                      (app.ts)
  │  Parses the Cookie header into req.cookies object.
  │  The auth token lives here as req.cookies.auth_token.
  │
  ▼
[6] apiRateLimit                        (app.ts → rateLimit.middleware.ts)
  │  Global guard: 300 requests per minute per IP.
  │  Uses an in-memory sliding window. Responds 429 if exceeded.
  │
  ▼
[7] Route-specific rate limit           (post.routes.ts → rateLimit.middleware.ts)
  │  e.g. createPostRateLimit: 30 posts/hour per IP
  │  Runs only on the matched route, before auth is checked.
  │
  ▼
[8] requireAuth                         (auth.middleware.ts)
  │  Reads req.cookies.auth_token.
  │  Calls verifyToken() — jwt.verify() with JWT_SECRET.
  │  If valid, looks up the user in MongoDB by userId from the token payload.
  │  Attaches user to req.currentUser. Throws 401 if anything fails.
  │
  ▼
[9] upload.single('image')              (multer.ts) — only on createPost
  │  Validates file MIME type (jpeg/png/webp only).
  │  Enforces 5MB size limit.
  │  Stores file in memory as req.file.buffer — never touches disk.
  │
  ▼
[10] validate(schema)                   (validate.middleware.ts)
  │  Runs req.body through the Zod schema (e.g. createPostSchema).
  │  On failure: sets res.locals.errorMessage, responds 400 with {message, field}.
  │  On success: replaces req.body with the parsed+sanitized output (strips unknown fields).
  │
  ▼
[11] Controller                         (e.g. post.controller.ts)
  │  Reads req.body, req.params, req.query, req.currentUser, req.file.
  │  Calls the appropriate service function.
  │  Writes res.status(...).json(...).
  │  Passes errors to next(err).
  │
  ▼
[12] Service                            (e.g. post.service.ts)
  │  All business logic lives here.
  │  Queries MongoDB. Applies access control. Transforms data.
  │  Throws ApiError for expected failures (404, 403, 409, etc.).
  │
  ▼
[13] errorHandler                       (error.middleware.ts) — only if an error occurred
  │  Catches anything passed to next(err).
  │  ApiError → sends the status code and message from the error.
  │  MulterError → maps error code to a user-friendly message.
  │  Anything else → logs full error server-side, sends generic 500 to client.
  │
  ▼
Client receives response
```

**Total layers for an authenticated POST: 13**
**Total layers for a public GET (no auth, no file, no rate limit): 9**

---

## 4. API Design

### Base URL
```
/api/v1/
```
The `/v1/` prefix allows future breaking changes to ship as `/v2/` without removing existing endpoints. Old clients keep working.

### Response Envelope
Every response — success or error — uses the same shape:
```json
{ "success": true, "data": { ... }, "message": "..." }
{ "success": false, "message": "...", "field": "email" }
```
`field` is present only on validation errors to tell the frontend exactly which input to highlight.

### Endpoint Map

#### Auth — `/api/v1/auth`
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/register` | No | Create account, receive cookie |
| POST | `/login` | No | Authenticate, receive cookie |
| POST | `/logout` | No | Clear auth cookie |
| GET | `/me` | Yes | Get current user profile |

#### Posts — `/api/v1/posts`
| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | Yes | Paginated feed (cursor-based) |
| POST | `/` | Yes | Create post (text + optional image) |
| GET | `/:id` | Yes | Get single post with likedByMe |
| PATCH | `/:id` | Yes | Update post content/visibility |
| DELETE | `/:id` | Yes | Delete post + comments + all likes |
| POST | `/:id/like` | Yes | Toggle like on post |
| GET | `/:id/likes` | Yes | List users who liked the post |
| GET | `/:id/comments` | Yes | Paginated top-level comments |
| POST | `/:id/comments` | Yes | Add a comment |

#### Comments — `/api/v1/comments`
| Method | Path | Auth | Description |
|---|---|---|---|
| DELETE | `/:id` | Yes | Delete comment + replies + all likes |
| POST | `/:id/like` | Yes | Toggle like on comment |
| GET | `/:id/likes` | Yes | List users who liked the comment |
| GET | `/:id/replies` | Yes | Paginated replies |
| POST | `/:id/replies` | Yes | Add a reply |

#### Replies — `/api/v1/replies`
| Method | Path | Auth | Description |
|---|---|---|---|
| DELETE | `/:id` | Yes | Delete reply + its likes |
| POST | `/:id/like` | Yes | Toggle like on reply |
| GET | `/:id/likes` | Yes | List users who liked the reply |

### Why all read endpoints require auth
The feed requires login. If `GET /posts/:id/comments` were public, an attacker who knows a comment ID could read comments on a private post by bypassing the feed's auth check entirely. All read endpoints are protected to close this indirect access path.

### HTTP Method choices
- `POST` for like toggle — like/unlike is a state change, not an idempotent operation
- `PATCH` for update — partial update (content, visibility), not a full document replacement
- `DELETE` for deletions — cascade deletes happen synchronously in a `Promise.all`

---

## 5. Database & Model Design

### Why MongoDB

Social feed data is document-shaped. A post with its author, image, counts, and visibility is one self-contained document. Reading the feed doesn't require joining across normalized tables — one query with a `populate` on `author` returns everything needed.

MongoDB's horizontal scaling model (sharding) is also better suited to write-heavy social workloads than vertical PostgreSQL scaling.

### User Model

```
{ firstName, lastName, email (unique), passwordHash (select:false), avatar }
```

**`passwordHash` with `select: false`** — Mongoose excludes this field from every query by default. It is physically impossible to accidentally return the hash in a response. Only `auth.service.ts login()` explicitly opts in with `.select('+passwordHash')`.

**`unique: true` on email** — Creates the index automatically. No separate `schema.index({ email: 1 })` call; that would create a duplicate index, wasting storage and write overhead.

**`versionKey: false`** — Disables Mongoose's `__v` field. It serves no purpose in this application.

### Post Model

```
{ author (ref User), content, image?, visibility, likeCount, commentCount }
```

**Stored counters (`likeCount`, `commentCount`)** — Counting likes with `COUNT(*)` on every feed request would be expensive at scale. These counters are maintained with atomic `$inc` operations, so reading the count is always O(1) from the document itself.

**Two indexes:**
```
{ visibility: 1, _id: -1 }  — public feed query
{ author: 1, _id: -1 }      — user's own posts
```
The compound visibility index makes the feed query a direct index scan rather than a collection scan. At millions of posts, this difference is the difference between milliseconds and seconds.

### Comment Model

```
{ postId, author, content, parentId (null = comment, set = reply), likeCount, replyCount }
```

**Why comments and replies share one collection** — A reply is structurally identical to a comment with one extra field (`parentId`). Separate collections would duplicate the schema, the service functions, and the routes. The single collection with `parentId` is the pattern used by Reddit, Twitter, and most comment systems at scale.

**One level of nesting enforced in code** — `createReply` checks `if (parent.parentId !== null) throw 400`. Deeply nested threads create UX problems and recursive query complexity.

**Indexes:**
```
{ postId: 1, parentId: 1, createdAt: 1 }  — load top-level comments for a post
{ parentId: 1, createdAt: 1 }              — load replies for a comment
```

### Like Model

```
{ userId, targetId, targetType ('post'|'comment'), postId, parentCommentId? }
```

**Why a separate Like collection (not embedded arrays)** — Embedding likes as `likes: [userId]` on the Post document has three fatal problems at scale:
1. MongoDB's document size limit is 16MB. A viral post with millions of likes would hit this.
2. Checking `likedByMe` requires scanning the entire array — O(n) per post.
3. Preventing duplicate likes requires application-level deduplication logic.

With a separate collection, a unique compound index `{ userId, targetId, targetType }` prevents double-likes at the database level. Any duplicate attempt is rejected by MongoDB before reaching application code.

**Polymorphic design (`targetType`)** — One Like collection handles post likes, comment likes, and reply likes. Adding "like a user profile" in the future is a one-line schema change, not a new collection and new service.

**Denormalized `postId` on every Like** — When a post is deleted, its comments and replies must also be deleted, and so must all their likes. Without `postId` on Like, you would need to load all comment IDs into memory first:
```js
// Bad — loads thousands of IDs into memory
const commentIds = await Comment.find({ postId }).distinct('_id');
await Like.deleteMany({ targetId: { $in: commentIds } });
```
With `postId` on Like, the entire cascade is one query:
```js
await Like.deleteMany({ postId: id }) // cleans post likes + comment likes + reply likes
```

**`parentCommentId` on reply likes** — Same principle for comment deletion. When a top-level comment is deleted, its replies and their likes must be cleaned. `parentCommentId` stores the parent comment's ID on reply-like documents, enabling:
```js
Like.deleteMany({ $or: [{ targetId: commentId }, { parentCommentId: commentId }] })
```
No reply IDs loaded into memory.

---

## 6. Authentication & Authorization

### JWT in httpOnly Cookie

Two patterns exist: JWT in `localStorage` or JWT in a `httpOnly` cookie.

`localStorage` is accessible to any JavaScript on the page. An XSS attack (injected script from a compromised dependency, a DOM injection, or a rogue ad) can read it and send the token to an attacker's server.

A `httpOnly` cookie **cannot be read by JavaScript at all** — not even by the page that set it. The browser attaches it to requests automatically. There is no script in existence that can extract its value.

Cookie configuration:
```
httpOnly: true     — no JavaScript access
secure: true       — HTTPS only (production)
sameSite: 'lax'    — blocks CSRF on cross-site POST/DELETE/PATCH
path: '/'          — sent on every request to this origin
maxAge: 7 days     — auto-expiry
```

### JWT Payload

```json
{ "userId": "abc123" }
```

Only the user's ID is stored in the token. The `requireAuth` middleware verifies the token and then fetches the user from MongoDB to get current user data. This means if a user is deleted, the next request will fail authentication correctly, even though the token is technically still valid.

### Constant-time Login

A naive login implementation does:
```js
const user = await User.findOne({ email });
if (!user) throw new Error('Invalid credentials');
const match = await bcrypt.compare(password, user.passwordHash);
```
This is vulnerable to **timing attacks**. When the email doesn't exist, the function returns immediately. When it does exist, `bcrypt.compare` takes ~100ms. An attacker can determine whether an email is registered by measuring response time.

The fix — always run `bcrypt.compare` regardless of whether the user exists:
```js
const passwordHash = user?.passwordHash ?? '$2b$12$invalidhashpaddingtomaintaintiming0000000000000';
const match = await bcrypt.compare(password, passwordHash);
if (!user || !match) throw new ApiError(401, 'Invalid email or password');
```
Both paths take the same time. The attacker learns nothing from timing.

### IDOR Protection

IDOR (Insecure Direct Object Reference) — accessing another user's resource by guessing an ID.

The rule applied everywhere: **always return 404, never 403 for unauthorized resource access**.

If you return 403 on a private post, you've confirmed the post exists. An attacker can enumerate IDs and map out what content exists even without access. 404 reveals nothing.

```js
if (post.visibility === 'private' && String(post.author) !== currentUserId) {
  throw new ApiError(404, 'Post not found'); // not 403
}
```

The same applies to delete and update — ownership failures always return 404.

---

## 7. Security Decisions

### helmet
Sets HTTP security headers on every response automatically. Key headers:
- `X-Frame-Options: DENY` — prevents clickjacking (embedding in an iframe)
- `X-Content-Type-Options: nosniff` — prevents MIME sniffing attacks
- `Content-Security-Policy` — restricts what resources the browser will load

### CORS
Configured to only accept requests from `FRONTEND_URL`. The `credentials: true` flag allows the browser to send cookies on cross-origin requests (required since frontend and backend are on different origins in development).

### Rate Limiting — Tiered Strategy

| Limit | Window | Target |
|---|---|---|
| 300 req/min | 1 min | Global API — DoS protection |
| 10 attempts | 15 min | Login — brute force protection |
| 5 attempts | 1 hour | Register — bot/spam protection |
| 30 posts | 1 hour | Create post — spam protection |
| 60 comments | 1 hour | Create comment — spam protection |

Rate limits are per IP address. `standardHeaders: true` exposes `RateLimit-*` headers so the frontend can read remaining quota and show a countdown.

### Zod Input Validation
Every request body is validated before reaching the service layer. Unknown fields are stripped automatically (`result.data` only contains fields defined in the schema). This prevents mass assignment attacks where an attacker sends extra fields like `{ "isAdmin": true }` hoping the ORM writes them to the database.

### Password Requirements
```
min 8 characters, max 64, alphanumeric only
```
Max 64 prevents a bcrypt DoS — bcrypt's work factor scales with input length. Feeding a 1MB password string can make bcrypt run for minutes. The 64-character cap prevents this.

### Race Condition on Registration
`User.findOne({ email })` followed by `User.create()` has a window where two simultaneous requests can both pass the existence check. The `User.create()` is wrapped in try/catch to handle MongoDB's duplicate key error (code 11000) as a second line of defense.

---

## 8. Performance Decisions

### Cursor-based Pagination

Offset pagination (`SKIP 10000 LIMIT 20`) is O(n) — MongoDB must scan and discard 10,000 documents. At millions of posts this becomes seconds of latency.

Cursor pagination uses the last seen `_id` as a stable pointer:
```js
filter._id = { $lt: new ObjectId(cursor) } // "give me posts older than this"
```
Combined with the index `{ visibility: 1, _id: -1 }`, this is a direct index range scan — O(log n) regardless of how many total posts exist.

Offset pagination also breaks on live data. If 5 posts are created while a user scrolls, every subsequent page is shifted — duplicates and skipped posts appear. Cursor pagination is immune to this because it anchors to a specific document, not a position.

### N+1 Query Prevention

For `likedByMe` on a feed page of 20 posts, a naive approach would make 20 separate database queries:
```js
// BAD — 20 round trips
for (const post of posts) {
  post.likedByMe = await Like.exists({ userId, targetId: post._id });
}
```

The correct approach: batch all 20 IDs into one `$in` query, build a Set, resolve membership in O(1):
```js
// GOOD — always 2 queries regardless of page size
const postIds = page.map(p => p._id);
const userLikes = await Like.find({ userId, targetId: { $in: postIds }, targetType: 'post' })
  .select('targetId').lean();
const likedSet = new Set(userLikes.map(l => String(l.targetId)));
post.likedByMe = likedSet.has(String(post._id)); // O(1)
```
The same pattern is applied in `getComments` and `getReplies`.

### `.lean()` on All Read Queries

Mongoose documents are full JavaScript class instances with methods, getters, change tracking, and prototype chains. `.lean()` returns plain JavaScript objects instead — roughly 5x faster and lower memory, because Mongoose skips all the object construction overhead.

Every read query uses `.lean()`. `.lean()` is omitted only on `save()`-based writes (not used here — all writes use `create()`, `updateOne()`, `deleteOne()`).

### Atomic `$inc` for Counters

```js
Post.updateOne({ _id: id }, { $inc: { likeCount: 1 } })
```

`$inc` is atomic at the document level. Two simultaneous like requests cannot both read `likeCount: 5`, both add 1, and both write `6`. MongoDB serializes the operations at the storage engine level — one writes 6, the other writes 7. This is the correct approach for any shared counter under concurrent writes.

### Index Strategy Summary

| Collection | Index | Purpose |
|---|---|---|
| User | `{ email: 1 }` (unique) | Login lookup |
| Post | `{ visibility: 1, _id: -1 }` | Public feed query |
| Post | `{ author: 1, _id: -1 }` | User's own posts |
| Comment | `{ postId: 1, parentId: 1, createdAt: 1 }` | Comments on a post |
| Comment | `{ parentId: 1, createdAt: 1 }` | Replies on a comment |
| Like | `{ userId, targetId, targetType }` (unique) | Prevent duplicate likes |
| Like | `{ targetId, targetType }` | Fetch all likers |
| Like | `{ postId: 1 }` | Cascade delete on post delete |
| Like | `{ parentCommentId: 1 }` | Cascade delete on comment delete |

---

## 9. Error Handling & Logging

### ApiError Class

```ts
throw new ApiError(404, 'Post not found');
throw new ApiError(409, 'Email already registered', 'email');
```

Services throw typed errors with an explicit status code and optional `field`. The global error handler serializes them. This keeps business logic clean — services never touch `res`, they just throw.

### Global Error Handler — Single Catch Point

One `errorHandler` middleware at the bottom of the Express stack handles all errors:
- `ApiError` → sends `statusCode` + `message` + optional `field`
- `MulterError` → maps file upload error codes to user-friendly messages
- Anything else → logs full error with stack trace server-side, sends generic "Something went wrong" to client — **never leaks stack traces, file paths, or query details to the client**

### Logging Strategy

```
[14:32:01.123] INFO: POST /api/v1/posts { status: 201, ms: 243 }
[14:32:01.456] WARN: POST /api/v1/auth/login { status: 400, ms: 6, error: "[email] Required" }
[14:32:01.789] ERROR: GET /api/v1/posts { status: 500, ms: 12, err: { ... } }
```

- Level is determined by status code: `>=500` error, `>=400` warn, rest info
- Health check endpoint (`/health`) is excluded from logs to reduce noise
- `res.locals.errorMessage` is the bridge between middleware/service errors and the request logger — every place that sends a 4xx/5xx sets this field so the logger captures it
- pino-pretty in development (colorized, human-readable), structured JSON in production (parseable by Datadog, CloudWatch, etc.)

---

## 10. Image Upload

### Flow

```
Frontend (multipart/form-data)
  → multer (memory storage, validates MIME + size)
  → service calls uploadImage(file.buffer)
  → Cloudinary returns a URL
  → URL stored in Post document
```

### Why Memory Storage (not Disk)

Disk writes are slow and require cleanup jobs. In a multi-server deployment behind a load balancer, a file written to one server's disk is inaccessible to the other servers. Memory storage keeps the file in RAM for the duration of the request — the buffer is passed directly to Cloudinary's upload stream and then garbage collected.

### Validation at the Edge

MIME type and file size are validated in multer's `fileFilter` and `limits` — before the file reaches the service layer or any business logic. A 6MB video file is rejected immediately at the HTTP layer, not after being fully buffered and passed down the stack.

Allowed types: `image/jpeg`, `image/png`, `image/webp`
Max size: 5MB

---

## 11. Cascade Deletes

### The Problem

When a post is deleted, three categories of data must be cleaned up:
1. The post itself
2. All comments and replies on the post
3. All likes — on the post, on each comment, and on each reply

The naive approach for #3 loads all comment IDs into memory:
```js
const commentIds = await Comment.find({ postId }).distinct('_id'); // could be 10,000 IDs
await Like.deleteMany({ targetId: { $in: commentIds } });
```
At scale this is a memory and latency problem.

### The Solution — Denormalized References on Like

Every Like document stores a `postId` (which post it ultimately belongs to) and, for reply likes, a `parentCommentId` (which top-level comment the reply belongs to).

**Post delete:**
```js
await Promise.all([
  Post.deleteOne({ _id: id }),
  Comment.deleteMany({ postId: id }),
  Like.deleteMany({ postId: id }),  // cleans all likes in one query
]);
```

**Comment delete:**
```js
await Promise.all([
  Comment.deleteOne({ _id: id }),
  Comment.deleteMany({ parentId: id }),
  Like.deleteMany({ $or: [
    { targetId: id },             // likes on the comment itself
    { parentCommentId: id },      // likes on all replies to it
  ]}),
]);
```

No IDs are loaded into memory. Each operation is a single indexed query regardless of how many comments or replies exist.
