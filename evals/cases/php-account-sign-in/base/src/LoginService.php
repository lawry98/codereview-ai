<?php

declare(strict_types=1);

namespace Acme\Accounts;

final class LoginService
{
    private ?string $unknownUserHash = null;

    public function __construct(private readonly UserRepository $users)
    {
    }

    /**
     * Returns the user's id when the e-mail address and the password match, null otherwise.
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

        return $user['id'];
    }

    private function unknownUserHash(): string
    {
        return $this->unknownUserHash ??= password_hash(bin2hex(random_bytes(16)), PASSWORD_DEFAULT);
    }
}
