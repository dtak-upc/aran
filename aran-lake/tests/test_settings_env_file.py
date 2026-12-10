"""A `.env` beside the service is shared with other tools; a key the lake does not own is not an error."""

import json

from aran_lake.config import Profile, Settings


def test_a_foreign_key_in_the_env_file_does_not_stop_the_lake(tmp_path, monkeypatch):
    # Docker Compose reads COMPOSE_PROJECT_NAME from the same file. The lake refused to start on it.
    (tmp_path / ".env").write_text("COMPOSE_PROJECT_NAME=aran-two\nARAN_LAKE_S3_REGION=from-file\n")
    monkeypatch.chdir(tmp_path)

    settings = Settings(
        database_url="postgresql+asyncpg://u:p@localhost/x",
        s3_endpoint_url="http://localhost:3900",
        s3_bucket="b",
        s3_access_key="a",  # type: ignore[arg-type]
        s3_secret_key="s",  # type: ignore[arg-type]
        shared_secrets_json=json.dumps({"k": "v" * 32}),
        profile=Profile.DEV,
    )

    assert settings.s3_region == "from-file"
