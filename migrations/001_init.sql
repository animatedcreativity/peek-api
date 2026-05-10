-- peek-api schema v1
-- Owner-only web login; projects own bearer tokens for the JSON API; runs persist screenshot/video output metadata.

CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  username      VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS sessions (
  id         CHAR(64) PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  INDEX idx_sessions_expires (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS projects (
  id         INT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  user_id    INT UNSIGNED NOT NULL,
  label      VARCHAR(64) NOT NULL UNIQUE,
  token      CHAR(48) NOT NULL UNIQUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_projects_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS runs (
  id            CHAR(26) PRIMARY KEY,
  project_id    INT UNSIGNED NOT NULL,
  kind          ENUM('screenshot','interact') NOT NULL,
  url           TEXT,
  viewport      JSON,
  format        VARCHAR(16),
  full_page     TINYINT(1) NOT NULL DEFAULT 0,
  steps         JSON,
  status        ENUM('ok','error') NOT NULL,
  error         TEXT,
  output_path   VARCHAR(255),
  output_mime   VARCHAR(64),
  output_bytes  INT UNSIGNED,
  video_path    VARCHAR(255),
  source        ENUM('api','ui') NOT NULL DEFAULT 'api',
  started_at    DATETIME(3) NOT NULL,
  duration_ms   INT UNSIGNED,
  INDEX idx_runs_project_started (project_id, started_at),
  CONSTRAINT fk_runs_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB;
