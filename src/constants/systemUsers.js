/**
 * User ids set aside for the application itself, for changes no person makes.
 * They are written to event_log.user_id like any other user id.
 *
 * JOBS_USER_ID: every change a scheduled job makes. runJob() (src/jobs/runJob.js)
 * runs each task as this user, so the audit log shows
 * user_id = JOBS_USER_ID and action = "job:<job name>".
 *
 * It is 0 because MySQL never gives 0 to a row it numbers itself (users.id
 * starts at 1), so a job's change can never be mistaken for a person's.
 * Do not use 1: the first user created in a new database gets that id. To
 * record jobs as a real account instead, create a user without a password
 * (it cannot sign in) and put its id here.
 */
export const JOBS_USER_ID = 0;
