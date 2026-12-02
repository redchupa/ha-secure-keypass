# Test fixtures

| File | Origin | Notes |
|---|---|---|
| `bitwarden-encrypted-pbkdf2.json` | KeePassXC `tests/data/bitwarden_encrypted_export.json` (GPL-3.0) | Real password-protected Bitwarden export, KDF PBKDF2-SHA256. Password `a`. One entry about keepassxc.org. |
| `bitwarden-encrypted-argon2id.json` | KeePassXC `tests/data/bitwarden_encrypted_argon2id_export.json` (GPL-3.0) | Same, KDF Argon2id. Password `a`. |

Kept byte for byte (excluded from Prettier). Every other import fixture is built inside the tests from synthetic data (`example.com`, `user@example.com`).
