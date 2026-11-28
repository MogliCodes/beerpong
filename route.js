// The fixed route of the kiosk tour (Sub PRD F-01, D-02). Pure data: the tour flow
// reads it and never names a kiosk. Later routes (F-03) and games (F-02) only add data.

export const GAMES = {
  beerpong: { name: 'Beerpong', icon: '🏓' },
};

export const ROUTE = {
  id: 'koeln-1',
  name: 'Büdchentour Köln',
  stations: [
    { id: 'jazz-kiosk', name: 'Jazz Kiosk', lat: 50.95261990844424, lng: 6.955254285706799, game: 'beerpong' },
    { id: 'kiosk-kim', name: 'Kiosk Kim', lat: 50.94900732807122, lng: 6.950070517339871, game: 'beerpong' },
    { id: 'ayson-eryigit-kiosk', name: 'Ayson Eryigit Kiosk', lat: 50.942075816633064, lng: 6.9357057385755505, game: 'beerpong' },
  ],
};
