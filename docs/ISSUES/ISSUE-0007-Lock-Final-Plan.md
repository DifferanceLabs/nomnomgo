# ISSUE-0007: Lock Final Plan

- Title: Lock Final Plan
- Epic: EPIC-001 Core Planning
- Priority: P0
- MVP: Yes
- Milestone: M1 - Local MVP
- Story ID: CP-007

## User Story

As an organizer, I want to finalize the plan so everyone knows the outcome.

## Description

Allow the organizer to choose one final suggestion and move the planning session into a locked state.

## Acceptance Criteria

- The organizer can lock one final option from the plan suggestions.
- Locked plans show the final venue or activity clearly.
- Voting and suggestion edits are disabled or controlled after lock.
- The locked state survives reloads according to the selected persistence layer.
- An invitee can explicitly mark a locked itinerary **Seen this version**. Opening the plan or choosing an RSVP leaves the acknowledgment untouched.
- The organizer can see which invitees acknowledged the current version, which last acknowledged an earlier version, and which have yet to acknowledge. A new lock requires a fresh acknowledgment. An invitee acting on an older screen cannot acknowledge the newer version.

## Technical Notes

- Apply `supabase/migrations/009_locked_itinerary_acknowledgments.sql` before publishing the matching account API. Existing locked plans start at version 1 with no recorded acknowledgments.
- Treat locking as a state transition with analytics and audit hook points.
- Avoid destructive changes to suggestions or votes during lock.

## Two-account acceptance

1. Lock an itinerary as its organizer. On a second account, open the plan and choose **Not going**. The organizer should see the RSVP and an outstanding acknowledgment.
2. Tap **Seen this version** as the invitee. On the organizer’s open Friends screen, verify the named invitee acknowledged version 1 and still has the same RSVP.
3. Reopen the itinerary, change a stop duration, and lock again. The organizer should see the invitee last acknowledged version 1 and is awaiting version 2.
4. Acknowledge version 2 and reopen the plan in fresh sessions for both accounts. Both should show the saved acknowledgment and the invitee’s independently chosen RSVP.

## Dependencies

- ISSUE-0006
- ISSUE-0009
- ISSUE-0048

## Future Considerations

- Reopen, reservation handoff, and calendar export should build on the locked state.
