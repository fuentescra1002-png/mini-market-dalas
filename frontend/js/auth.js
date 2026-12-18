/* ==========================================================================
   Autenticación Privada (Sin acceso demo público)
   ========================================================================== */
window.App = window.App || {};

App.authModule = {
  init(onAuthenticated) {
    const form = document.getElementById("login-form");
    const errEl = document.getElementById("login-error");
    const submitBtn = document.getElementById("btn-login-submit");

    const showError = (msg) => {
      errEl.textContent = msg;
      errEl.classList.remove("hidden");
    };
    const clearError = () => {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    };

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      clearError();
      const email = document.getElementById("login-email").value.trim();
      const password = document.getElementById("login-password").value;

      submitBtn.disabled = true;
      submitBtn.textContent = "Verificando acceso...";
      try {
        const res = await App.api.post(
          "/api/v1/auth/login",
          { email, password },
          { skipAuthRedirect: true }
        );
        const { token, user, api_key } = res.data;
        App.storage.setSession(token, user, api_key);
        form.reset();
        onAuthenticated(user);
      } catch (err) {
        showError(err.message);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Ingresar al Sistema";
      }
    });
  },
};
