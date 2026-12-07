import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { get, setApiOrg } from "./api";

export interface ClubInfo {
  id: number;
  name: string;
  shortName: string;
  source: "benzing" | "manual" | "joint";
}

interface ClubState {
  org: number;
  clubs: ClubInfo[];
  club: ClubInfo | null;
  setOrg: (id: number) => void;
  reloadClubs: () => Promise<void>;
}

const ClubContext = createContext<ClubState>({ org: 1, clubs: [], club: null, setOrg: () => {}, reloadClubs: async () => {} });
const KEY = "qrpc.org";

function saved(): number {
  try {
    return Number(localStorage.getItem(KEY)) || 1;
  } catch {
    return 1;
  }
}

/** The club shown across the site (QRPC, another club, or the joint results). Remembered on this device. */
export function ClubProvider({ children }: { children: ReactNode }) {
  const [org, setOrgState] = useState(() => {
    const o = saved();
    setApiOrg(o);
    return o;
  });
  const [clubs, setClubs] = useState<ClubInfo[]>([]);

  const setOrg = (id: number) => {
    setApiOrg(id);
    setOrgState(id);
    try {
      localStorage.setItem(KEY, String(id));
    } catch {
      /* private mode */
    }
  };

  const reloadClubs = async () => {
    try {
      const list = await get<ClubInfo[]>("/api/clubs");
      setClubs(list);
      if (list.length && !list.some((c) => c.id === org)) setOrg(list[0]!.id);
    } catch {
      setClubs([]);
    }
  };
  useEffect(() => {
    void reloadClubs();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const club = clubs.find((c) => c.id === org) ?? null;
  return <ClubContext.Provider value={{ org, clubs, club, setOrg, reloadClubs }}>{children}</ClubContext.Provider>;
}

export const useClub = () => useContext(ClubContext);

/** Club picker for the header. Hidden while QRPC is the only club. */
export function ClubSelect({ className = "" }: { className?: string }) {
  const { org, clubs, setOrg } = useClub();
  if (clubs.length < 2) return null;
  return (
    <select
      aria-label="Club"
      className={`max-w-32 rounded-md border border-white/30 bg-white/10 px-2 py-1 text-sm font-semibold text-brand-ink ${className}`}
      value={org}
      onChange={(e) => setOrg(Number(e.target.value))}
    >
      {clubs.map((c) => (
        <option key={c.id} value={c.id} className="text-ink">
          {c.shortName}
        </option>
      ))}
    </select>
  );
}
