# Security Specification & Data Invariants

## Data Invariants
1. Default-deny catch-all (`match /{document=**}`) blocks all unauthenticated and unspecified path access.
2. Users can only read/write their own `/users/{userId}` and `/users/{userId}/private/info` documents with verified emails (`email_verified == true`).
3. Self-assigned admin privilege escalation is blocked: users can only create `/users/{userId}` with `role == 'salesman'` and cannot modify `role` on update unless `isAdmin()`.
4. `wipBatches/{batchId}` documents require `ownerId == request.auth.uid`, valid ID format, strict key allowlists (`hasAll` + `hasOnly`), bounded string/array lengths, and server timestamps (`request.time`).
5. `allow list` on `/wipBatches` enforces `resource.data.ownerId == request.auth.uid` (no blanket reads).

## Dirty Dozen Adversarial Payloads
1. Unauthenticated read/write to `/users/u1` -> `PERMISSION_DENIED`
2. Unverified email (`email_verified: false`) writing `/wipBatches/b1` -> `PERMISSION_DENIED`
3. Privilege escalation on create `/users/u1` with `role: 'admin'` -> `PERMISSION_DENIED`
4. Shadow field injection (`{ isVerified: true }`) on `/wipBatches/b1` -> `PERMISSION_DENIED`
5. Identity spoofing (`ownerId: 'other-uid'`) on `/wipBatches/b1` -> `PERMISSION_DENIED`
6. Oversized document ID (`1500` chars) on `/wipBatches/<long>` -> `PERMISSION_DENIED`
7. Client-forged `createdAt` timestamp (not `request.time`) -> `PERMISSION_DENIED`
8. Mutating immutable `ownerId` or `createdAt` during update -> `PERMISSION_DENIED`
9. Blanket `list` query on `/wipBatches` without `where('ownerId', '==', uid)` -> `PERMISSION_DENIED`
10. Reading another user's PII `/users/other/private/info` -> `PERMISSION_DENIED`
11. Unbounded `updatedWoNumbers` array (`> 50` entries or wrong element type) -> `PERMISSION_DENIED`
12. Terminal state overwrite (`status` changed after `'confirmed'` by non-admin) -> `PERMISSION_DENIED`
