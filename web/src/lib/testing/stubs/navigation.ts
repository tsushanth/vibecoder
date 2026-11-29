// Stand-in for next/navigation in render tests.
export const useRouter = () => ({ push: () => {}, replace: () => {}, back: () => {}, refresh: () => {}, prefetch: () => {} });
