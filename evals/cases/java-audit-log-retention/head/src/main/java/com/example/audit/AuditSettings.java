package com.example.audit;

import java.util.Map;

/**
 * Audit log settings, read from the environment at startup.
 *
 * @param pageSize      default number of events per page in audit queries
 * @param retentionDays how long audit events are kept before the nightly cleanup deletes them
 */
public record AuditSettings(int pageSize, int retentionDays) {

    public static AuditSettings fromEnvironment(Map<String, String> env) {
        return new AuditSettings(
                positiveInt(env, "AUDIT_PAGE_SIZE", 50),
                positiveInt(env, "AUDIT_RETENTION_DAYS", 365));
    }

    static int positiveInt(Map<String, String> env, String name, int defaultValue) {
        String value = env.get(name);
        if (value == null || value.isBlank()) {
            return defaultValue;
        }
        int parsed;
        try {
            parsed = Integer.parseInt(value.trim());
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException(name + " must be a whole number, got: " + value, e);
        }
        if (parsed <= 0) {
            throw new IllegalArgumentException(name + " must be positive, got: " + value);
        }
        return parsed;
    }
}
