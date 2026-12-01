# Security Specification & Data Invariants

## Data Invariants
1. Default-deny catch-all (`match /{document=**}`) blocks all unauthenticated and unspecified path access.
2. Users can only read/write their own `/users/{userId}` and `/users/{userId}/private/info` documents with verified emails (`email_verified == true`).
3. Self-assigned admin privilege escalation is blocked: users can only create `/users/{userId}` with `role == 'salesman'` and cannot modify `role` on update unless `isAdmin()`.
4. Operational collections (`/clients`, `/orders`, `/orders/{orderNumber}/lines`, `/workOrders`, `/workOrders/{woNumber}/lines`, `/workOrders/{woNumber}/clientLinks`, `/workOrders/{woNumber}/receipts`, `/deliveries`, `/manufacturers`, `/catalogDesigns`, `/catalogVariations`, `/wipBatches`) require `isVerifiedUser()`, strict `hasAll` + `hasOnly` field allowlists, valid regex IDs (`^[a-zA-Z0-9_-]+$`), `ownerId == request.auth.uid` on create, immutable `ownerId`/`createdAt` on update, and server timestamps (`request.time`).
5. Subcollections (`/orders/{orderNumber}/lines`, `/workOrders/{woNumber}/lines`, `/workOrders/{woNumber}/clientLinks`, `/workOrders/{woNumber}/receipts`) enforce Master Gate parent ownership (`get()` on parent document) for single-document `get`/`create`/`update`/`delete`, while `allow list` validates `resource.data.ownerId == request.auth.uid || isAdmin()` without cross-document lookups.
6. Explicit `allow delete` rules permit permanent deletion of owned or admin-managed records (`/clients`, `/orders`, `/orders/{orderNumber}/lines`, `/workOrders`, `/workOrders/{woNumber}/lines`, `/workOrders/{woNumber}/clientLinks`, `/workOrders/{woNumber}/receipts`, `/deliveries`, `/manufacturers`, `/catalogDesigns`, `/catalogVariations`) solely by verified record owners or verified admins.
7. `/users/{userId}/private/preferences` restricts workspace layout/role preferences strictly to `isOwner(userId)` on write and `isOwner(userId) || isAdmin()` on `get`, with bounded map/list sizes and `request.time`.

## Dirty Dozen Adversarial Payloads
1. Unauthenticated read/write to `/users/u1` or `/orders/ORD-000101` -> `PERMISSION_DENIED`
2. Unverified email (`email_verified: false`) writing `/orders/ORD-000101` or `/workOrders/WO-000001` -> `PERMISSION_DENIED`
3. Privilege escalation on create `/users/u1` with `role: 'admin'` -> `PERMISSION_DENIED`
4. Shadow field injection (`{ extraFlag: true }`) on `/orders/ORD-000101` or `/clients/cl_1` -> `PERMISSION_DENIED`
5. Identity spoofing (`ownerId: 'other-uid'`) on create in `/orders/ORD-000101`, `/workOrders/WO-000001`, or `/clients/cl_1` -> `PERMISSION_DENIED`
6. Oversized document ID (`> 128` chars) or disallowed characters (`.`, `/`) -> `PERMISSION_DENIED`
7. Client-forged `createdAt` or `updatedAt` timestamp (not `request.time`) -> `PERMISSION_DENIED`
8. Mutating immutable `ownerId`, doc key, or `createdAt` during update -> `PERMISSION_DENIED`
9. Blanket `list` query by non-admin without `where('ownerId', '==', uid)` -> `PERMISSION_DENIED`
10. Reading/deleting another user's `/orders/otherOrder/lines/ol_1` or `/users/other/private/preferences` -> `PERMISSION_DENIED`
11. Unbounded `photos` (`> 10`), `updatedWoNumbers` (`> 50`), or `categoryOrder` (`> 20`) list -> `PERMISSION_DENIED`
12. Deleting a `/wipBatches/{batchId}` audit record -> `PERMISSION_DENIED`
