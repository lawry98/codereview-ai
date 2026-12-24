<?php

declare(strict_types=1);

namespace Acme\Accounts;

use PDO;

final class UserRepository
{
    public function __construct(private readonly PDO $db)
    {
    }

    /**
     * @return array{id: int, password_hash: string}|null
     */
    public function findByEmail(string $email): ?array
    {
        $statement = $this->db->prepare('SELECT id, password_hash FROM users WHERE email = :email');
        $statement->execute(['email' => $email]);
        $row = $statement->fetch(PDO::FETCH_ASSOC);

        return $row === false ? null : ['id' => (int) $row['id'], 'password_hash' => $row['password_hash']];
    }
}
