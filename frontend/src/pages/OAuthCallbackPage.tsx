import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import { setToken } from "../lib/api";

type Props = {
  onSuccess: (message?: string) => void;
  onError: (message: string) => void;
};

export default function OAuthCallbackPage({ onSuccess, onError }: Props) {
  const location = useLocation();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const token = params.get("token");
    const message = params.get("message") ?? undefined;
    const error = params.get("error");

    if (token) {
      setToken(token);
      onSuccess(message);
      return;
    }

    if (error) {
      onError(error);
      return;
    }

    onError("OAuth callback response was incomplete.");
  }, [location.search, onSuccess, onError]);

  return (
    <section className="auth-landing">
      <div className="wordle-bg wordle-bg-main" />
      <div className="wordle-bg wordle-bg-grid" />
      <div className="wordle-bg wordle-bg-vignette" />
      <div className="auth-card">
        <h2>Signing you in...</h2>
        <p className="auth-subtitle">Completing OAuth authentication.</p>
      </div>
    </section>
  );
}
