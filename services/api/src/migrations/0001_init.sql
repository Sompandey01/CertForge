-- 0001: the user-data schema. This is ALL the database holds.
--
-- Flashcards, questions, the roadmap and the command cheat-sheet are static and
-- identical for every user, so they ship inside the api image
-- (src/content/data.json) and never touch the database.
--
-- The schema itself ("progress") is created and owned by the app role in
-- src/bootstrap.js; migrations only ever create objects inside it. No extension
-- is required: gen_random_uuid() is built into PostgreSQL 13+.
--
-- card_id and question_id are plain INTs that refer to ids in data.json. They
-- are stable on purpose (see content-src/generate-content.cjs).

CREATE TABLE progress.users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE,              -- NULL for guest accounts
  password_hash TEXT,                     -- NULL for guest accounts
  display_name  TEXT NOT NULL DEFAULT 'Learner',
  is_guest      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX users_guest_idx ON progress.users (is_guest, last_seen_at);

-- One row per (user, card). box 0-5, due drives the review queue.
CREATE TABLE progress.card_reviews (
  user_id       UUID NOT NULL REFERENCES progress.users(id) ON DELETE CASCADE,
  card_id       INT  NOT NULL,
  track_id      TEXT NOT NULL,
  box           SMALLINT NOT NULL DEFAULT 0 CHECK (box BETWEEN 0 AND 5),
  due_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen          INT NOT NULL DEFAULT 0,
  lapses        INT NOT NULL DEFAULT 0,
  starred       BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, card_id)
);
CREATE INDEX card_reviews_due_idx ON progress.card_reviews (user_id, track_id, due_at);

CREATE TABLE progress.question_attempts (
  user_id       UUID NOT NULL REFERENCES progress.users(id) ON DELETE CASCADE,
  question_id   INT  NOT NULL,
  track_id      TEXT NOT NULL,
  domain_key    TEXT NOT NULL,
  attempts      INT NOT NULL DEFAULT 0,
  correct       INT NOT NULL DEFAULT 0,
  in_drill_pool BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, question_id)
);
CREATE INDEX question_attempts_track_idx ON progress.question_attempts (user_id, track_id, domain_key);
CREATE INDEX question_attempts_drill_idx ON progress.question_attempts (user_id, track_id) WHERE in_drill_pool;

CREATE TABLE progress.exam_attempts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES progress.users(id) ON DELETE CASCADE,
  track_id      TEXT NOT NULL,
  question_count INT NOT NULL,
  correct       INT NOT NULL,
  scaled        INT NOT NULL,
  seconds       INT NOT NULL DEFAULT 0,
  by_domain     JSONB NOT NULL DEFAULT '{}'::jsonb,
  taken_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX exam_attempts_user_idx ON progress.exam_attempts (user_id, track_id, taken_at DESC);

CREATE TABLE progress.roadmap_progress (
  user_id       UUID NOT NULL REFERENCES progress.users(id) ON DELETE CASCADE,
  track_id      TEXT NOT NULL,
  day           INT  NOT NULL,
  completed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, track_id, day)
);

CREATE TABLE progress.streaks (
  user_id       UUID NOT NULL REFERENCES progress.users(id) ON DELETE CASCADE,
  track_id      TEXT NOT NULL,
  current       INT NOT NULL DEFAULT 0,
  best          INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, track_id)
);

-- Tutor conversations are deliberately NOT stored. See README §9.6.
