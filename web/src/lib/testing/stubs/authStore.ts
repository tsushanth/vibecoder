// Stand-in for the signed-in user store in render tests: nobody is signed in.
export const useAuthStore = <T,>(selector: (s: { user: null }) => T): T => selector({ user: null });
