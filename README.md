# SplitMate – Technical Requirements & Implementation Specification

**Document Version:** 1.0  
**Date:** December 2, 2026  
**Project Type:** Private Expense Sharing Android Application  
**Target Users:** 2–10 users initially  
**Budget:** ₹0 – No paid services, APIs, subscriptions or mandatory purchases  
**Working Project Name:** SplitMate

---

# 1. Project Overview

Build a private expense-sharing Android application inspired by Splitwise.

The application allows a small group of people to record shared expenses, divide expenses between members, track balances, record repayments and synchronize information across multiple Android devices.

All users must access the same shared cloud data using individual accounts.

The application is intended for personal and family use, not commercial distribution.

## Primary objectives

1. Allow users to create private expense groups.
2. Allow users to invite other members.
3. Allow all authorized members to add expenses.
4. Support equal and custom expense splitting.
5. Automatically calculate who owes whom.
6. Record settlements between members.
7. Synchronize changes between devices.
8. Support basic offline expense entry.
9. Protect data through authentication and database-level access controls.
10. Generate a standalone Android APK.

# 2. Mandatory Zero-Cost Requirements

The application must be developed without paid services.

| Component | Technology | Budget |
|---|---|---|
| Android application | React Native + Expo | Free |
| Programming language | TypeScript | Free |
| Cloud database | Supabase PostgreSQL Free | Free tier |
| Authentication | Supabase Auth | Free tier |
| Real-time updates | Supabase Realtime | Free tier |
| Local database | Expo SQLite | Free |
| Navigation | Expo Router | Free |
| Icons | Material Community Icons / Lucide | Free |
| Source control | GitHub Free | Free |
| Android build | Local Android SDK + Gradle | Free |
| APK distribution | Private file sharing | Free |

## Strict restrictions

- Do not introduce paid APIs.
- Do not use paid AI services.
- Do not use paid notification services.
- Do not integrate payment gateways.
- Do not require Google Play Store publishing.
- Do not require a custom domain.
- Do not require SMS authentication.
- Do not introduce any paid dependency.
- Do not assume unlimited Supabase usage.
- Do not make EAS paid cloud builds mandatory.

The application must remain functional within the applicable free-tier limits.

Document any feature that could exceed free-tier limits before implementing it.

# 3. Technology Architecture

## Frontend

- React Native
- Expo
- TypeScript
- Expo Router
- Expo SQLite
- Supabase JavaScript SDK

## Backend

Supabase provides:

- PostgreSQL database
- User authentication
- Row Level Security
- Realtime subscriptions
- Database migrations

## Architecture

Android Device A
  |
  | React Native Application
  |
  v
Supabase Authentication
  |
  v
Supabase PostgreSQL Database
  |
  v
Supabase Realtime
  |
  v
Android Device B

Every device must connect to the same Supabase project.

Do not implement separate databases for individual users.

# 4. Application Structure

Use a modular architecture.

Suggested directory structure:

```text
splitmate/
|
├── app/
│   ├── _layout.tsx
│   ├── index.tsx
│   ├── (auth)/
│   │   ├── login.tsx
│   │   └── register.tsx
│   ├── (tabs)/
│   │   ├── index.tsx
│   │   ├── groups.tsx
│   │   ├── activity.tsx
│   │   └── profile.tsx
│   ├── groups/
│   │   ├── create.tsx
│   │   ├── [id].tsx
│   │   ├── members.tsx
│   │   ├── balances.tsx
│   │   └── settings.tsx
│   ├── expenses/
│   │   ├── add.tsx
│   │   ├── [id].tsx
│   │   └── edit.tsx
│   └── settlements/
│       └── add.tsx
|
├── src/
│   ├── components/
│   ├── database/
│   ├── services/
│   │   ├── supabase.ts
│   │   ├── auth.service.ts
│   │   ├── group.service.ts
│   │   ├── expense.service.ts
│   │   └── settlement.service.ts
│   ├── repositories/
│   ├── hooks/
│   ├── contexts/
│   ├── utils/
│   ├── calculations/
│   ├── types/
│   ├── constants/
│   └── theme/
|
├── supabase/
│   └── migrations/
|
├── assets/
├── app.json
├── package.json
└── tsconfig.json
```

The agent may adjust the structure when technically justified, but must maintain clear separation between UI, business logic, database access and synchronization.

# 5. Authentication

Each user must have an individual account.

Required functionality:

- Register using email and password.
- Login using email and password.
- Logout.
- Persist authenticated sessions securely.
- Display user profile.
- Allow profile name updates.

Avoid SMS OTP because it may introduce costs.

Use Supabase Auth.

For the initial private deployment, email confirmation can be disabled if appropriate. Explain the security implications before configuring this.

Do not store passwords in application tables.

Never expose the Supabase service-role key in the Android application.

Only the public anon/publishable key may be included, protected by correctly configured database RLS policies.

# 6. Group Management

Users must be able to create private groups.

Required fields:

- Group ID
- Group name
- Description (optional)
- Created by
- Created date
- Currency
- Group status

Initial supported currency:

INR (Indian Rupee).

## Group membership

A user can:

- Create a group.
- Invite members.
- Join a group using an invitation code.
- View group members.
- View group expenses.
- Add expenses.
- View balances.
- Record settlements.

Group creator automatically becomes the group administrator.

## Invitation system

Implement private invitation codes.

Requirements:

- Generate unique random invitation codes.
- Store invitation codes securely.
- Set expiration dates.
- Support revocation.
- Prevent unauthorized group access.
- Prevent duplicate membership.
- Validate invitation codes on the server.

Use a secure database function or equivalent server-side mechanism for joining groups.

Do not implement invitations by simply inserting membership records from an unrestricted client request.

# 7. Database Design

Create proper PostgreSQL migrations.

## Table: profiles

| Column | Type |
|---|---|
| id | UUID, references auth.users |
| display_name | TEXT |
| created_at | TIMESTAMPTZ |
| updated_at | TIMESTAMPTZ |

## Table: groups

| Column | Type |
|---|---|
| id | UUID |
| name | TEXT |
| description | TEXT |
| currency | TEXT |
| created_by | UUID |
| created_at | TIMESTAMPTZ |
| updated_at | TIMESTAMPTZ |

## Table: group_members

| Column | Type |
|---|---|
| id | UUID |
| group_id | UUID |
| user_id | UUID |
| role | TEXT |
| joined_at | TIMESTAMPTZ |
| status | TEXT |

Unique constraint: group_id + user_id.

Roles:

- ADMIN
- MEMBER

## Table: group_invites

| Column | Type |
|---|---|
| id | UUID |
| group_id | UUID |
| invite_code_hash | TEXT |
| created_by | UUID |
| expires_at | TIMESTAMPTZ |
| max_uses | INTEGER |
| used_count | INTEGER |
| revoked_at | TIMESTAMPTZ |
| created_at | TIMESTAMPTZ |

## Table: expenses

| Column | Type |
|---|---|
| id | UUID |
| group_id | UUID |
| description | TEXT |
| amount_paise | BIGINT |
| paid_by | UUID |
| category | TEXT |
| expense_date | DATE |
| notes | TEXT |
| created_by | UUID |
| created_at | TIMESTAMPTZ |
| updated_at | TIMESTAMPTZ |
| deleted_at | TIMESTAMPTZ |

Store all monetary values as integer paise.

Example:

₹1,250.50 = 125050 paise.

Do not use floating-point numbers for financial calculations.

## Table: expense_splits

| Column | Type |
|---|---|
| id | UUID |
| expense_id | UUID |
| group_id | UUID |
| user_id | UUID |
| share_paise | BIGINT |
| created_at | TIMESTAMPTZ |

The sum of all shares must equal the expense amount.

## Table: settlements

| Column | Type |
|---|---|
| id | UUID |
| group_id | UUID |
| from_user_id | UUID |
| to_user_id | UUID |
| amount_paise | BIGINT |
| settlement_date | DATE |
| notes | TEXT |
| created_by | UUID |
| created_at | TIMESTAMPTZ |
| updated_at | TIMESTAMPTZ |
| deleted_at | TIMESTAMPTZ |

Validate that the sender and recipient are different group members.

## Additional requirements

- Add foreign keys.
- Add appropriate indexes.
- Add unique constraints.
- Add check constraints for monetary values.
- Use database transactions for multi-table operations.
- Add updated_at handling.
- Use soft deletion where appropriate.
- Add audit information for important modifications.

# 8. Expense Management

Users must be able to create expenses.

Expense form fields:

1. Description
2. Amount
3. Paid by
4. Participants
5. Split method
6. Category
7. Expense date
8. Notes

## Split methods

### A. Equal split

Example:

Total expense: ₹1,200

Members: 3

Each share:

₹400

### B. Unequal/custom split

Example:

Total expense: ₹1,200

- Person A: ₹500
- Person B: ₹400
- Person C: ₹300

The application must validate that the split total equals the expense amount.

### C. Excluded participants

Allow users to exclude selected members from an expense.

Only selected participants receive an expense share.

## Paid by another member

The payer and expense creator may be different people.

Example:

Person A enters an expense paid by Person B.

Person B must receive the appropriate credit.

# 9. Balance Calculation Engine

This is one of the most important modules.

Implement balance calculations in a dedicated service.

Do not duplicate financial calculation logic across UI components.

For each user:

Net balance = Total amount paid - Total assigned expense shares + Net settlements paid.

More precisely, for a given user:

Net balance =
Total payments made by user
- Total shares assigned to user
+ Settlements sent by user
- Settlements received by user

Positive balance means the group owes that user.

Negative balance means that user owes the group.

Example:

Total group expense: ₹3,000

Three members:

- A paid ₹2,000.
- B paid ₹1,000.
- C paid ₹0.

Equal split:

Each person's share = ₹1,000.

Final balances:

- A: +₹1,000
- B: ₹0
- C: -₹1,000

Therefore:

C owes A ₹1,000.

## Settlement simplification

Implement a simplified debt calculation algorithm.

Example:

A is owed ₹1,000.
B owes ₹600.
C owes ₹400.

Suggested settlements:

- B pays A ₹600.
- C pays A ₹400.

The total settlement amount must remain equal to the outstanding group debt.

Do not automatically create settlement records when merely displaying suggested payments.

# 10. Settlement Management

Allow members to record repayments.

Fields:

- Paid by
- Paid to
- Amount
- Date
- Notes

After settlement:

- Update the calculated balances.
- Display settlement history.
- Synchronize the change with other devices.
- Prevent duplicate submissions.

A settlement is a recorded repayment, not an actual money transfer.

Do not integrate payment gateways or claim that money has been transferred.

# 11. Real-Time Synchronization

Use Supabase Realtime.

Subscribe to relevant changes in:

- expenses
- expense_splits
- settlements
- group_members

When a user adds an expense:

1. Validate the expense.
2. Save it to Supabase using an atomic database transaction.
3. Save its splits.
4. Receive the committed update.
5. Notify relevant subscribed screens.
6. Recalculate balances.
7. Update all connected devices.

Important:

Realtime is for notifying clients of changes.

The database remains the source of truth.

Do not rely only on locally calculated values for financial records.

# 12. Offline Support

Implement basic offline-first support using Expo SQLite.

Requirements:

- Cache group data.
- Cache expense history.
- Allow offline expense creation.
- Maintain a pending synchronization queue.
- Synchronize pending records when internet returns.
- Prevent duplicate expense submissions.
- Display pending/synced/failed status.

Use UUIDs generated on the device for offline-created records.

Use idempotent operations and unique identifiers.

For conflicts:

- Never silently overwrite another user's expense.
- Use updated_at/version checks.
- Display a conflict message where manual resolution is required.
- Preserve locally pending data until safely synchronized.

Offline settlement creation should be handled carefully to avoid inconsistent balances.

# 13. Application Screens

Implement these screens.

## Authentication

- Login
- Registration

## Main dashboard

Display:

- Total group expenses
- Number of groups
- Amount you owe
- Amount owed to you
- Recent activity
- Quick add expense

## Groups

- Group list
- Create group
- Group details
- Group members
- Invitation management
- Group settings

## Expense management

- Add expense
- Edit expense
- Expense details
- Delete expense
- Expense history
- Category filtering

## Balances

- Individual balances
- Who owes whom
- Suggested settlements
- Settlement history

## Profile

- User details
- Logout
- Currency settings
- Data export
- Application information

# 14. UI/UX Requirements

Design a polished, modern Android application.

Design direction:

- Clean financial dashboard.
- Compact cards.
- Clear expense hierarchy.
- Consistent typography.
- Rounded components.
- Subtle shadows.
- Green for positive balances.
- Red for negative balances.
- Dark navy and neutral backgrounds.
- Proper loading and empty states.

Avoid excessive animations.

Avoid oversized dashboard cards.

Ensure all screens work on smaller Android displays.

Support Android back navigation.

Use proper loading, error and success feedback.

Use reusable components and consistent design tokens.

# 15. Security Requirements

Security is mandatory even for a private application.

Implement Row Level Security for every user-accessible table.

Rules:

1. Only authenticated users can access protected data.
2. Only members of a group can read its data.
3. Only authorized group members can create expenses.
4. Expense modifications must follow creator/admin permissions.
5. Only group administrators can manage group membership and invitations.
6. Settlement records must belong to valid group members.
7. Users cannot modify other users' profiles or privileged roles.
8. Users cannot access data belonging to unrelated groups.
9. Invitation codes must not be exposed in public group queries.
10. Sensitive database operations must be validated server-side.

Use database functions for critical operations when necessary.

Never trust client-side validation alone.

# 16. Data Backup and Export

Implement CSV export.

Users should be able to export:

- Group expenses
- Individual expense shares
- Settlements
- Group balances

Use proper CSV escaping and INR formatting.

Also document how the administrator can export a database backup using available Supabase tools.

Do not assume that a free hosted database provides unlimited automatic backups.

# 17. Performance Requirements

The application should support an initial target of 2–10 users.

Optimize for:

- Small database queries.
- Proper database indexes.
- Pagination for expense history.
- Efficient Realtime subscriptions.
- Limited unnecessary API requests.
- Local caching.
- Fast screen transitions.

Avoid querying every expense when only summary data is required.

# 18. Android Build and Distribution

The application must produce a standalone signed APK.

Development environment:

- Windows
- Node.js
- Java 17
- Android SDK
- Expo
- Gradle

Build strategy:

1. Configure Expo.
2. Configure Android native project.
3. Generate native Android files using Expo prebuild.
4. Build using local Gradle.
5. Configure release signing.
6. Generate signed APK.
7. Test installation on multiple devices.
8. Distribute APK privately.

Do not require Google Play Store.

Do not require a paid EAS subscription.

Document the APK signing key location and backup requirements.

Never lose the release signing key because future APK updates must use compatible signing credentials.

# 19. Testing Requirements

Create unit tests for financial calculations.

Mandatory scenarios:

### Test 1: Equal split

Expense ₹1,200 among 3 users.

Expected share: ₹400 each.

### Test 2: Unequal split

Expense ₹1,200.

Shares: ₹500, ₹400, ₹300.

Expected total: ₹1,200.

### Test 3: Rounding

Expense ₹100 among 3 users.

Expected shares: ₹33.34, ₹33.33, ₹33.33.

Total must equal ₹100.

### Test 4: Multiple payments

A pays ₹2,000.
B pays ₹1,000.
Three users split equally.

Expected balances:

A: +₹1,000.
B: ₹0.
C: -₹1,000.

### Test 5: Settlement

C pays A ₹500.

Expected balances:

A: +₹500.
B: ₹0.
C: -₹500.

### Test 6: Group isolation

User from Group A must not access Group B records.

### Test 7: Real-time sync

Create an expense on Device A.

Verify that Device B receives the update.

### Test 8: Offline sync

Create an expense offline.

Reconnect and verify that the expense is synchronized exactly once.

### Test 9: Duplicate submission

Submit the same pending expense more than once.

Verify that duplicate records are not created.

# 20. Development Phases

Build the project incrementally.

## Phase 1 – Foundation

- Initialize Expo.
- Configure TypeScript.
- Configure navigation.
- Configure theme.
- Connect Supabase.
- Create initial migrations.

Deliverable: Working Android application foundation.

## Phase 2 – Authentication

- Registration.
- Login.
- Session management.
- Profile.

Deliverable: Users can register and authenticate.

## Phase 3 – Group Management

- Create groups.
- Invitation codes.
- Join groups.
- Member management.

Deliverable: Multiple users can access the same group.

## Phase 4 – Expenses

- Add expenses.
- Edit expenses.
- Delete expenses.
- Equal splitting.
- Custom splitting.

Deliverable: Shared expense management.

## Phase 5 – Balances

- Balance engine.
- Debt simplification.
- Settlement recording.
- Settlement history.

Deliverable: Correct financial calculations.

## Phase 6 – Synchronization

- Realtime subscriptions.
- Local SQLite.
- Offline queue.
- Duplicate prevention.
- Conflict handling.

Deliverable: Reliable multi-device synchronization.

## Phase 7 – Release

- Security review.
- Testing.
- Signed APK.
- Installation testing.
- Private distribution.

Deliverable: Production-ready private Android application.

# 21. Mandatory Instructions to the AI Coding Agent

Follow these instructions throughout development.

1. Read this entire specification before starting implementation.
2. Inspect the existing development environment before installing dependencies.
3. Create a separate project named splitmate.
4. Do not modify the existing SpendoraX project.
5. Do not introduce unnecessary dependencies.
6. Do not introduce paid services.
7. Never expose privileged Supabase credentials.
8. Implement proper database migrations.
9. Implement and test RLS policies before exposing database operations.
10. Keep financial calculations in dedicated reusable modules.
11. Use integer paise for all financial calculations.
12. Avoid unnecessary database queries.
13. Do not remove existing functionality when implementing new features.
14. Do not overwrite user data or production data.
15. Do not generate mock success responses for failed database operations.
16. Handle loading, error, offline and empty states.
17. Test each development phase before proceeding.
18. Provide complete replacement files when replacing existing files.
19. Keep changes limited to the current development phase.
20. Explain important architectural decisions before introducing major changes.

## Development reporting

After each phase, report:

- Files created.
- Files modified.
- Dependencies added.
- Database migrations created.
- Features completed.
- Tests executed and results.
- Known issues.
- Next development phase.

Do not claim a feature is completed unless it has been implemented and tested.

# 22. Definition of Done

The project is considered ready for initial release when:

- Multiple users can register.
- Users can create private groups.
- Members can join using invitation codes.
- Members can add and split expenses.
- Balances are calculated correctly.
- Members can record settlements.
- Changes synchronize across devices.
- Offline expense creation works reliably.
- Group-level data access is secure.
- No paid service is required.
- The Android APK installs and runs successfully.
- The release signing key is backed up.
- Critical financial calculation tests pass.

---

# Final Development Objective

Build a lightweight, secure, reliable and user-friendly Android expense-sharing application.

The main priority is not to reproduce every Splitwise feature.

The priority is to provide reliable shared expense tracking for a small private group with real-time cloud synchronization and zero mandatory operating costs.
