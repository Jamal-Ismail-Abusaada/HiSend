//! Device identity: one P-256 key and one self-signed certificate, created on first run.
//! A device *is* its certificate fingerprint. Names and addresses are only hints.

use crate::util::sha256;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::Resumption;
use rustls::crypto::{ring as ring_provider, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{ClientConfig, DigitallySignedStruct, DistinguishedName, Error, ServerConfig, SignatureScheme};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Arc;

pub struct Identity {
    pub fingerprint: [u8; 32],
    pub client: Arc<ClientConfig>,
    pub server: Arc<ServerConfig>,
}

fn bad(what: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what.to_string())
}

impl Identity {
    pub fn load_or_create(dir: &Path) -> io::Result<Self> {
        let file = dir.join("identity.bin");
        let bytes = match fs::read(&file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let bytes = Self::generate()?;
                let temp = dir.join("identity.tmp");
                let mut out = fs::File::create(&temp)?;
                out.write_all(&bytes)?;
                out.sync_all()?;
                fs::rename(&temp, &file)?;
                bytes
            }
            Err(e) => return Err(e),
        };
        // Layout: certificate length (u32 LE), certificate, PKCS#8 key.
        let len = bytes.get(..4).map(|b| u32::from_le_bytes(b.try_into().unwrap()) as usize);
        let (cert, key) = match len {
            Some(len) if bytes.len() > 4 + len => (bytes[4..4 + len].to_vec(), bytes[4 + len..].to_vec()),
            _ => return Err(bad("identity file is damaged")),
        };
        Self::from_parts(cert, key)
    }

    fn generate() -> io::Result<Vec<u8>> {
        let key = rcgen::KeyPair::generate().map_err(bad)?;
        // The certificate carries no personal data: it is seen by every peer.
        let cert = rcgen::CertificateParams::new(vec!["hisend".to_string()])
            .map_err(bad)?
            .self_signed(&key)
            .map_err(bad)?;
        let der = cert.der();
        let mut out = (der.len() as u32).to_le_bytes().to_vec();
        out.extend_from_slice(der);
        out.extend_from_slice(&key.serialize_der());
        Ok(out)
    }

    fn from_parts(cert: Vec<u8>, key: Vec<u8>) -> io::Result<Self> {
        let fingerprint = sha256(&[&cert]);
        let cert = CertificateDer::from(cert);
        // Deprecated only for lacking post-quantum key exchange. The alternative provider is several
        // times larger, and a recording of a transfer inside one's own network is not the threat here.
        #[allow(deprecated)]
        let mut provider = ring_provider::default_provider();
        provider.cipher_suites = vec![
            ring_provider::cipher_suite::TLS13_AES_128_GCM_SHA256,
            ring_provider::cipher_suite::TLS13_CHACHA20_POLY1305_SHA256,
        ];
        let provider = Arc::new(provider);
        let verifier = Arc::new(PossessionOnly(provider.clone()));
        let make_key = || PrivateKeyDer::from(PrivatePkcs8KeyDer::from(key.clone()));

        let mut client = ClientConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(bad)?
            .dangerous()
            .with_custom_certificate_verifier(verifier.clone())
            .with_client_auth_cert(vec![cert.clone()], make_key())
            .map_err(bad)?;
        client.resumption = Resumption::disabled();
        client.enable_sni = false;

        let mut server = ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(bad)?
            .with_client_cert_verifier(verifier)
            .with_single_cert(vec![cert], make_key())
            .map_err(bad)?;
        server.send_tls13_tickets = 0;

        Ok(Self { fingerprint, client: Arc::new(client), server: Arc::new(server) })
    }
}

/// There is no certificate authority between two personal devices. TLS proves that the peer
/// owns the key of the certificate it shows; the session layer then decides, by fingerprint,
/// whether that device is trusted. A connection is useless until that second step succeeds.
#[derive(Debug)]
struct PossessionOnly(Arc<CryptoProvider>);

impl PossessionOnly {
    fn check(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }
}

impl ServerCertVerifier for PossessionOnly {
    fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<ServerCertVerified, Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        Err(Error::General("TLS 1.2 is not allowed".into()))
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        self.check(m, c, d)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

impl ClientCertVerifier for PossessionOnly {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: UnixTime) -> Result<ClientCertVerified, Error> {
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, _: &[u8], _: &CertificateDer<'_>, _: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        Err(Error::General("TLS 1.2 is not allowed".into()))
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        self.check(m, c, d)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}
