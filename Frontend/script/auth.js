// Shared auth state for every page: fills .auth-area nav slots with
// Login/Sign Up (logged out) or a face-icon account menu (logged in).
// Clicking the face/name opens a dropdown with the Logout button.
(function () {
    const FACE_SVG = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9"></circle>
            <circle cx="9" cy="10" r="1.15" fill="currentColor" stroke="none"></circle>
            <circle cx="15" cy="10" r="1.15" fill="currentColor" stroke="none"></circle>
            <path d="M8.2 14.2c1 1.5 2.3 2.3 3.8 2.3s2.8-.8 3.8-2.3"></path>
        </svg>`;
    const LOGOUT_SVG = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
            <polyline points="16 17 21 12 16 7"></polyline>
            <line x1="21" y1="12" x2="9" y2="12"></line>
        </svg>`;

    function injectStyles() {
        if (document.getElementById("lexiAuthStyles")) return;
        const style = document.createElement("style");
        style.id = "lexiAuthStyles";
        style.textContent = `
            .auth-area .lexi-user-toggle {
                display: inline-flex; align-items: center; gap: .5rem;
                color: #222 !important; text-decoration: none; margin-right: 0 !important;
                padding: .3rem .55rem .3rem .35rem; border-radius: 50rem;
                line-height: 1.2; white-space: nowrap;
            }
            .auth-area .lexi-user-toggle:hover,
            .auth-area .lexi-user-toggle:focus-visible {
                color: #000080 !important; background: #f1f5ff; transform: none;
            }
            .auth-area .lexi-user-face {
                width: 34px; height: 34px; flex: 0 0 34px; border-radius: 50%;
                background: #e6eef9; border: 2px solid #000080; color: #000080;
                display: inline-flex; align-items: center; justify-content: center;
            }
            .auth-area .lexi-user-face svg { width: 21px; height: 21px; display: block; }
            .auth-area .lexi-user-toggle::after { margin-left: .1rem; color: #000080; }
            .auth-area .lexi-user-name { font-weight: 700; }
            .auth-area .lexi-user-dropdown {
                min-width: 190px; border-radius: 16px; padding: 8px; background: #fff;
                border: 1px solid #e6eef9; z-index: 1050;
            }
            .auth-area .lexi-logout-btn {
                display: flex; align-items: center; gap: .55rem; width: 100%;
                border: none; border-radius: 10px; padding: 10px 12px;
                background: transparent; color: #222; font-weight: 700; text-align: left;
            }
            .auth-area .lexi-logout-btn:hover,
            .auth-area .lexi-logout-btn:focus { background: #e6eef9; color: #000080; }
            .auth-area .lexi-logout-btn:disabled { opacity: .6; }
            .auth-area .lexi-logout-btn svg { width: 18px; height: 18px; flex: 0 0 18px; }
        `;
        document.head.appendChild(style);
    }

    function buildUserMenu(user) {
        const firstName = (user.name || user.username || "Account").trim().split(/\s+/)[0];
        const dropdown = document.createElement("div");
        dropdown.className = "dropdown lexi-user-menu";

        const toggle = document.createElement("a");
        toggle.className = "nav-link fw-bold dropdown-toggle lexi-user-toggle";
        toggle.href = "#";
        toggle.id = "lexiUserMenu";
        toggle.setAttribute("role", "button");
        toggle.setAttribute("data-bs-toggle", "dropdown");
        toggle.setAttribute("aria-expanded", "false");
        toggle.setAttribute("aria-label", `Account menu for ${firstName}`);
        toggle.title = `Logged in as ${user.username || firstName}`;

        const face = document.createElement("span");
        face.className = "lexi-user-face";
        face.innerHTML = FACE_SVG;

        const name = document.createElement("span");
        name.className = "lexi-user-name";
        name.textContent = firstName;

        toggle.append(face, name);

        const menu = document.createElement("ul");
        menu.className = "dropdown-menu dropdown-menu-end shadow-lg mt-2 lexi-user-dropdown";
        menu.setAttribute("aria-labelledby", "lexiUserMenu");

        const item = document.createElement("li");
        const logout = document.createElement("button");
        logout.type = "button";
        logout.className = "dropdown-item lexi-logout-btn";
        logout.innerHTML = `${LOGOUT_SVG}<span>Logout</span>`;
        logout.addEventListener("click", async () => {
            logout.disabled = true;
            try {
                await fetch("/api/auth/logout", { method: "POST" });
            } catch (e) { /* ignore network errors: still leave the page */ }
            window.location.href = "index.html";
        });
        item.appendChild(logout);
        menu.appendChild(item);
        dropdown.append(toggle, menu);
        return dropdown;
    }

    function buildLoggedOut() {
        const frag = document.createDocumentFragment();
        const login = document.createElement("a");
        login.className = "nav-link fw-bold";
        login.href = "login.html";
        login.textContent = "Login";
        const signup = document.createElement("a");
        signup.href = "signup.html";
        signup.textContent = "Sign Up";
        signup.className = "nav-link fw-bold";
        signup.style.cssText = "background:#000080;color:#fff !important;border-radius:50rem;padding:0.45rem 1.1rem !important;margin-left:0.35rem;";
        frag.append(login, signup);
        return frag;
    }

    function fillAreas(user) {
        document.querySelectorAll(".auth-area").forEach((area) => {
            area.innerHTML = "";
            area.appendChild(user ? buildUserMenu(user) : buildLoggedOut());
        });
    }

    // Shared auth state for other page scripts (home history, notes history).
    // `lexiAuthUser` is set once known; `lexiAuthReady` resolves with the user
    // object, or null for guests.
    window.lexiAuthUser = null;
    let resolveAuthReady;
    window.lexiAuthReady = new Promise((resolve) => { resolveAuthReady = resolve; });

    async function initAuth() {
        const areas = document.querySelectorAll(".auth-area");
        let user = null;
        if (areas.length) {
            injectStyles();
            try {
                const res = await fetch("/api/auth/me", { cache: "no-store" });
                if (res.ok) user = (await res.json()).user;
            } catch (e) { /* server unreachable: show logged-out links */ }
            fillAreas(user);
        }
        window.lexiAuthUser = user || null;
        resolveAuthReady(window.lexiAuthUser);
        window.dispatchEvent(new CustomEvent("lexi-auth-ready", { detail: window.lexiAuthUser }));
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initAuth);
    } else {
        initAuth();
    }
})();
