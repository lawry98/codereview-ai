package com.example.catalog

import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.http.HttpMethod
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.config.annotation.web.invoke
import org.springframework.security.config.http.SessionCreationPolicy
import org.springframework.security.web.SecurityFilterChain

@Configuration
class SecurityConfig {

    @Bean
    fun securityFilterChain(http: HttpSecurity): SecurityFilterChain {
        http {
            csrf { disable() }
            sessionManagement { sessionCreationPolicy = SessionCreationPolicy.STATELESS }
            oauth2ResourceServer { jwt { } }
            authorizeHttpRequests {
                authorize(HttpMethod.GET, "/api/products/**", permitAll)
                authorize("/api/admin/**", hasAuthority("SCOPE_catalog:admin"))
                authorize(anyRequest, authenticated)
            }
        }
        return http.build()
    }
}
