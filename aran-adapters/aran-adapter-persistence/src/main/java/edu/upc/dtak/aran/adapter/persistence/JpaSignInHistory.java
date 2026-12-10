package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.adapter.persistence.jpa.JpaRepositories.UserJpaRepository;
import edu.upc.dtak.aran.core.domain.SignInHistory;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * JPA-backed {@link SignInHistory}: an existence check on {@code app_user.last_seen_at} over the
 * accounts that hold a membership. While the answer is still "no" the table holds the bootstrap
 * owner and whatever strangers tried the front door, so it is cheap exactly when it is asked
 * repeatedly (see {@code FirstRunProbe}).
 */
@Component
@NullMarked
class JpaSignInHistory implements SignInHistory {

    private final UserJpaRepository users;

    JpaSignInHistory(UserJpaRepository users) {
        this.users = users;
    }

    @Override
    @Transactional(readOnly = true)
    public boolean aMemberHasSignedIn() {
        return users.existsMemberWithLastSeen();
    }
}
