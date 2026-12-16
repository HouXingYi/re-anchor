CREATE TABLE bookmark (
    owner_id ${identifierType} NOT NULL,
    id ${identifierType} NOT NULL,
    name VARCHAR(160) NOT NULL,
    url TEXT NOT NULL,
    url_hash BINARY(32) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (owner_id, id),
    UNIQUE (owner_id, url_hash),
    FOREIGN KEY (owner_id) REFERENCES app_user(id) ON DELETE CASCADE
);
CREATE INDEX bookmark_recent ON bookmark(owner_id, created_at, id);

INSERT INTO bookmark (owner_id,id,name,url,url_hash,created_at)
SELECT id,'starter-bilibili','B 站 · 科普视频','https://www.bilibili.com/video/BV1VKVK66E8K/',
       X'c1a19babcbe6b218d79448c9e393e450f02ca43dcdf0038de4ef2a77b2bd8566',CURRENT_TIMESTAMP(3)
FROM app_user;
