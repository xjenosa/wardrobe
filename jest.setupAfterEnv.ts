/* Firestore's stand-in starts every test with no garments, the way each test
   clears AsyncStorage for itself. */
beforeEach(() => jest.requireMock<typeof import('./src/lib/__mocks__/cloud')>('./src/lib/cloud').fake.reset());
