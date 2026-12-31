use grammers_session::{
    storages::{MemorySession, MemorySessionError},
    types::*,
    BoxFuture, Session,
};
use std::collections::HashMap;
use std::net::SocketAddrV4;
pub struct Routed(pub MemorySession, pub HashMap<i32, SocketAddrV4>);
type E = MemorySessionError;
// Telegram обновляет адреса через help.getConfig. Подменяем их при каждом
// чтении, иначе повторное подключение могло бы обойти выбранный прокси.
impl Session for Routed {
    type Error = E;
    fn home_dc_id(&self) -> Result<i32, E> {
        self.0.home_dc_id()
    }
    fn set_home_dc_id(&self, id: i32) -> BoxFuture<'_, Result<(), E>> {
        self.0.set_home_dc_id(id)
    }
    fn dc_option(&self, id: i32) -> Result<Option<DcOption>, E> {
        let Some(mut dc) = self.0.dc_option(id)? else {
            return Ok(None);
        };
        if !self.1.is_empty() {
            let Some(addr) = self.1.get(&id) else {
                return Ok(None);
            };
            dc.ipv4 = *addr;
            dc.ipv6 = std::net::SocketAddrV6::new(std::net::Ipv6Addr::LOCALHOST, 0, 0, 0);
        }
        Ok(Some(dc))
    }
    fn set_dc_option(&self, d: &DcOption) -> BoxFuture<'_, Result<(), E>> {
        self.0.set_dc_option(d)
    }
    fn peer(&self, id: PeerId) -> BoxFuture<'_, Result<Option<PeerInfo>, E>> {
        self.0.peer(id)
    }
    fn cache_peer(&self, p: PeerInfo) -> BoxFuture<'_, Result<(), E>> {
        self.0.cache_peer(p)
    }
    fn updates_state(&self) -> BoxFuture<'_, Result<UpdatesState, E>> {
        self.0.updates_state()
    }
    fn set_update_state(&self, u: UpdateState) -> BoxFuture<'_, Result<(), E>> {
        self.0.set_update_state(u)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn no_direct_fallback() {
        let addr = "127.0.0.1:12345".parse().unwrap();
        let s = Routed(MemorySession::default(), HashMap::from([(2, addr)]));
        let real = s.0.dc_option(2).unwrap().unwrap();
        s.set_dc_option(&real).await.unwrap();
        assert_eq!(s.dc_option(2).unwrap().unwrap().ipv4, addr);
        assert!(s.dc_option(1).unwrap().is_none());
    }
}
