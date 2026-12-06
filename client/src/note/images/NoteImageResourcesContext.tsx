import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { NoteImageResources } from './NoteImageResources';

const NoteImageResourcesContext = createContext<NoteImageResources | null>(null);

export function NoteImageResourcesProvider({ children }: { readonly children: ReactNode }) {
  const [resources] = useState(() => new NoteImageResources());
  useEffect(() => () => resources.dispose(), [resources]);
  return (
    <NoteImageResourcesContext.Provider value={resources}>
      {children}
    </NoteImageResourcesContext.Provider>
  );
}

export function useNoteImageResources(): NoteImageResources | null {
  return useContext(NoteImageResourcesContext);
}
