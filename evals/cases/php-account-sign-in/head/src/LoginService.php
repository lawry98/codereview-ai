<?php

declare(strict_types=1);

namespace Acme\Accounts;

final class LoginService
{
    private const HASH_ALGORITHM = PASSWORD_ARGON2ID;

    private ?string $unknownUserHash = null;

    public function __construct(private readonly UserRepository $users)
    {
    }

    /**
     * Returns the user's id when the e-mail address and the password match, null otherwise.
     * Hashes made with an older algorithm are upgraded on the next successful sign-in.
     */
    public function attempt(string $email, string $password): ?int
    {
        $user = $this->users->findByEmail(trim($email));
        if ($user === null) {
            // Verify against a throwaway hash so that unknown addresses take as long as wrong passwords.
            password_verify($password, $this->unknownUserHash());
            return null;
        }
        if (!password_verify($password, $user['password_hash'])) {
            return null;
        }
        if (password_needs_rehash($user['password_hash'], self::HASH_ALGORITHM)) {
            $this->users->updatePasswordHash($user['id'], password_hash($password, self::HASH_ALGORITHM));
        }

        return $user['id'];
    }

    private function unknownUserHash(): string
    {
        return $this->unknownUserHash ??= password_hash(bin2hex(random_bytes(16)), self::HASH_ALGORITHM);
    }
}
