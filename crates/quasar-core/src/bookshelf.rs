//! The bookshelf in the Library: how the user arranged it, its pets and its decorations. The
//! books themselves are Library items.

use serde::{Deserialize, Serialize};

/// Everything about the bookshelf that the user can change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Bookshelf {
    /// What the books are sorted by.
    pub order: Order,
    /// What stands on each shelf, from left to right. The first is the top of the case.
    pub shelves: Vec<Vec<OnShelf>>,
    /// The shelves as the user last arranged them by hand, while the books are sorted by
    /// something else.
    pub by_hand: Option<Vec<Vec<OnShelf>>>,
    /// The decorations, wherever they stand.
    pub things: Vec<Thing>,
    /// The pets.
    pub pets: Vec<Pet>,
    /// Let the pets walk around.
    pub roam: bool,
}

/// What the books are sorted by.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub enum Order {
    Topic,
    Author,
    Progress,
    /// Not at all: the user put them where they are.
    ByHand,
}

/// A book or a decoration on a shelf.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct OnShelf {
    /// The ID of a Library item or of a decoration.
    pub id: String,
    /// The space before it, in drawn pixels.
    pub gap: u16,
    /// What the plate below it says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "types", ts(optional))]
    pub label: Option<String>,
}

/// A decoration.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub struct Thing {
    pub id: String,
    pub kind: ThingKind,
}

/// What a decoration looks like.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub enum ThingKind {
    David,
    Plant,
    Lamp,
    Hourglass,
}

/// A pet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub struct Pet {
    pub id: String,
    pub kind: PetKind,
    /// Which of its kind's colors it has, from 0.
    pub coat: u8,
    pub name: String,
    /// Where it stays while the pets don't walk around.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "types", ts(optional))]
    pub at: Option<PetPlace>,
}

/// Where a pet is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct PetPlace {
    /// The shelf, from 0 for the top of the case.
    pub shelf: u16,
    /// How far from the left end of the shelf, in drawn pixels.
    pub x: u16,
    /// Whether it looks to the left.
    pub left: bool,
}

/// What a pet is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
#[allow(missing_docs)]
pub enum PetKind {
    Cat,
    Corgi,
    Duck,
}

/// How far the user has read a PDF.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "types", derive(ts_rs::TS))]
pub struct Reading {
    /// The Library item.
    pub id: String,
    /// Where they stopped, from 1. It is 0 until they have read in it.
    pub page: u32,
    /// How many pages it has.
    pub pages: u32,
}
